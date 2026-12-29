// Native macOS 13+ ScreenCaptureKit system audio capture excluding Rooftop's own PID,
// or, with `only_pid` > 0, the audio of that one application and its helper processes
// (the shared window's app).
// Weak-linked against ScreenCaptureKit so macOS 12 returns NULL cleanly (Rust then uses
// BlackHole/Loopback for a whole-computer share, nothing for a window's share).
#import <CoreAudio/CoreAudio.h>
#import <CoreMedia/CoreMedia.h>
#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/sysctl.h>

typedef void (*RooftopMacAudioCallback)(const float *interleaved_stereo,
                                        int frames,
                                        int sample_rate,
                                        void *ctx);

// Heap-allocated ARC holder so an async ScreenCaptureKit completion handler firing
// after a semaphore timeout never touches a dead stack frame.
@interface RooftopAsyncResult : NSObject
@property(atomic, strong) id value;
@property(atomic, strong) NSError *error;
@end

@implementation RooftopAsyncResult
@end

API_AVAILABLE(macos(13.0))
@interface RooftopMacAudioDelegate : NSObject <SCStreamOutput, SCStreamDelegate> {
@public
    _Atomic int stopped;
    // 0 = running, 1 = transient error (retryable), 2 = user explicitly stopped / declined
    _Atomic int stopReason;
    RooftopMacAudioCallback cb;
    void *ctx;
    float *scratch;
    size_t scratchCap;
}
@end

API_AVAILABLE(macos(13.0))
@implementation RooftopMacAudioDelegate

- (void)dealloc {
    if (self->scratch != NULL) {
        free(self->scratch);
        self->scratch = NULL;
        self->scratchCap = 0;
    }
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    (void)stream;
    int reason = 1;
    if (error != nil && [error.domain isEqualToString:SCStreamErrorDomain]) {
        if (error.code == SCStreamErrorUserStopped || error.code == SCStreamErrorUserDeclined) {
            reason = 2;
        }
    }
    atomic_store(&self->stopReason, reason);
}

- (void)stream:(SCStream *)stream
    didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer
                   ofType:(SCStreamOutputType)type {
    (void)stream;
    if (type != SCStreamOutputTypeAudio) {
        return;
    }
    if (atomic_load(&self->stopped) || self->cb == NULL) {
        return;
    }
    if (!CMSampleBufferIsValid(sampleBuffer) || !CMSampleBufferDataIsReady(sampleBuffer)) {
        return;
    }

    CMFormatDescriptionRef fmt = CMSampleBufferGetFormatDescription(sampleBuffer);
    if (fmt == NULL) {
        return;
    }
    const AudioStreamBasicDescription *asbd =
        CMAudioFormatDescriptionGetStreamBasicDescription(fmt);
    if (asbd == NULL || asbd->mFormatID != kAudioFormatLinearPCM ||
        (asbd->mFormatFlags & kAudioFormatFlagIsBigEndian) != 0 ||
        asbd->mSampleRate <= 0.0 || asbd->mChannelsPerFrame == 0) {
        return;
    }

    CMItemCount numFrames = CMSampleBufferGetNumSamples(sampleBuffer);
    if (numFrames <= 0 || numFrames > 192000) {
        return;
    }

    size_t ablSize = 0;
    OSStatus st = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
        sampleBuffer,
        &ablSize,
        NULL,
        0,
        NULL,
        NULL,
        0,
        NULL);
    if (st != noErr || ablSize < sizeof(AudioBufferList) || ablSize > 65536) {
        return;
    }

    AudioBufferList *abl = (AudioBufferList *)malloc(ablSize);
    if (abl == NULL) {
        return;
    }

    CMBlockBufferRef blockBuf = NULL;
    st = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
        sampleBuffer,
        NULL,
        abl,
        ablSize,
        NULL,
        NULL,
        kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
        &blockBuf);
    if (st != noErr || abl->mNumberBuffers == 0) {
        free(abl);
        if (blockBuf != NULL) {
            CFRelease(blockBuf);
        }
        return;
    }

    size_t needed = (size_t)numFrames * 2;
    if (needed > self->scratchCap) {
        float *grown = (float *)realloc(self->scratch, needed * sizeof(float));
        if (grown == NULL) {
            free(abl);
            if (blockBuf != NULL) {
                CFRelease(blockBuf);
            }
            return;
        }
        self->scratch = grown;
        self->scratchCap = needed;
    }

    const int isFloat = (asbd->mFormatFlags & kAudioFormatFlagIsFloat) != 0;
    const int isSignedInt = (asbd->mFormatFlags & kAudioFormatFlagIsSignedInteger) != 0;
    const int isNonInterleaved = (asbd->mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0;
    const int bits = (int)asbd->mBitsPerChannel;
    const int ch = (int)asbd->mChannelsPerFrame;
    int validFrames = 0;

    if (isFloat && bits == 32) {
        if (isNonInterleaved) {
            const AudioBuffer *b0 = &abl->mBuffers[0];
            if (b0->mData != NULL) {
                size_t avail0 = b0->mDataByteSize / sizeof(float);
                size_t n = (size_t)numFrames < avail0 ? (size_t)numFrames : avail0;
                const float *left = (const float *)b0->mData;
                const float *right = left;
                if (abl->mNumberBuffers >= 2 && abl->mBuffers[1].mData != NULL) {
                    size_t avail1 = abl->mBuffers[1].mDataByteSize / sizeof(float);
                    if (avail1 < n) {
                        n = avail1;
                    }
                    right = (const float *)abl->mBuffers[1].mData;
                }
                for (size_t i = 0; i < n; i++) {
                    self->scratch[i * 2] = left[i];
                    self->scratch[i * 2 + 1] = right[i];
                }
                validFrames = (int)n;
            }
        } else if (abl->mBuffers[0].mData != NULL) {
            const float *src = (const float *)abl->mBuffers[0].mData;
            size_t avail = abl->mBuffers[0].mDataByteSize / (sizeof(float) * (size_t)ch);
            size_t n = (size_t)numFrames < avail ? (size_t)numFrames : avail;
            for (size_t i = 0; i < n; i++) {
                float l = src[i * (size_t)ch];
                float r = ch >= 2 ? src[i * (size_t)ch + 1] : l;
                self->scratch[i * 2] = l;
                self->scratch[i * 2 + 1] = r;
            }
            validFrames = (int)n;
        }
    } else if (isSignedInt && bits == 16) {
        if (isNonInterleaved) {
            const AudioBuffer *b0 = &abl->mBuffers[0];
            if (b0->mData != NULL) {
                size_t avail0 = b0->mDataByteSize / sizeof(int16_t);
                size_t n = (size_t)numFrames < avail0 ? (size_t)numFrames : avail0;
                const int16_t *left = (const int16_t *)b0->mData;
                const int16_t *right = left;
                if (abl->mNumberBuffers >= 2 && abl->mBuffers[1].mData != NULL) {
                    size_t avail1 = abl->mBuffers[1].mDataByteSize / sizeof(int16_t);
                    if (avail1 < n) {
                        n = avail1;
                    }
                    right = (const int16_t *)abl->mBuffers[1].mData;
                }
                for (size_t i = 0; i < n; i++) {
                    self->scratch[i * 2] = (float)left[i] / 32768.0f;
                    self->scratch[i * 2 + 1] = (float)right[i] / 32768.0f;
                }
                validFrames = (int)n;
            }
        } else if (abl->mBuffers[0].mData != NULL) {
            const int16_t *src = (const int16_t *)abl->mBuffers[0].mData;
            size_t avail = abl->mBuffers[0].mDataByteSize / (sizeof(int16_t) * (size_t)ch);
            size_t n = (size_t)numFrames < avail ? (size_t)numFrames : avail;
            for (size_t i = 0; i < n; i++) {
                float l = (float)src[i * (size_t)ch] / 32768.0f;
                float r = ch >= 2 ? (float)src[i * (size_t)ch + 1] / 32768.0f : l;
                self->scratch[i * 2] = l;
                self->scratch[i * 2 + 1] = r;
            }
            validFrames = (int)n;
        }
    }

    if (validFrames > 0 && !atomic_load(&self->stopped)) {
        self->cb(self->scratch, validFrames, (int)(asbd->mSampleRate + 0.5), self->ctx);
    }

    free(abl);
    if (blockBuf != NULL) {
        CFRelease(blockBuf);
    }
}

@end

API_AVAILABLE(macos(13.0))
@interface RooftopMacAudioSession : NSObject
@property(nonatomic, strong) SCStream *stream;
@property(nonatomic, strong) RooftopMacAudioDelegate *delegate;
@property(nonatomic, strong) dispatch_queue_t audioQueue;
@end

@implementation RooftopMacAudioSession
@end

// Parent process of `pid`, or 0 when unknown.
static pid_t rooftop_parent_pid(pid_t pid) {
    struct kinfo_proc info;
    memset(&info, 0, sizeof(info));
    size_t size = sizeof(info);
    int mib[4] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, pid};
    if (sysctl(mib, 4, &info, &size, NULL, 0) != 0 || size == 0) {
        return 0;
    }
    return info.kp_eproc.e_ppid;
}

// YES when `pid` is `root` or runs below it.
static BOOL rooftop_descends_from(pid_t pid, pid_t root) {
    for (int depth = 0; depth < 32 && pid > 1; depth++) {
        if (pid == root) {
            return YES;
        }
        pid = rooftop_parent_pid(pid);
    }
    return NO;
}

// The shared window's app and its helpers: Chrome, Brave and Electron apps play sound from
// "Helper" processes, whose bundle id extends the app's (com.google.Chrome.helper) or whose
// parent is the app. Empty when the app itself is not shareable (gone).
API_AVAILABLE(macos(13.0))
static NSArray<SCRunningApplication *> *rooftop_app_tree(SCShareableContent *content, pid_t root) {
    NSString *helperPrefix = nil;
    BOOL rootFound = NO;
    for (SCRunningApplication *candidate in content.applications) {
        if (candidate.processID == root) {
            rootFound = YES;
            NSString *bundle = candidate.bundleIdentifier;
            if (bundle.length > 0) {
                helperPrefix = [bundle stringByAppendingString:@"."];
            }
            break;
        }
    }
    if (!rootFound) {
        return @[];
    }
    NSMutableArray<SCRunningApplication *> *tree = [NSMutableArray array];
    for (SCRunningApplication *candidate in content.applications) {
        NSString *bundle = candidate.bundleIdentifier;
        BOOL helperBundle = helperPrefix != nil && bundle.length > 0 && [bundle hasPrefix:helperPrefix];
        if (helperBundle || rooftop_descends_from(candidate.processID, root)) {
            [tree addObject:candidate];
        }
    }
    return tree;
}

void *rooftop_mac_screen_audio_start(RooftopMacAudioCallback cb, void *ctx, int only_pid) {
    if (cb == NULL) {
        return NULL;
    }
    if (@available(macOS 13.0, *)) {
        if (NSClassFromString(@"SCShareableContent") == nil ||
            NSClassFromString(@"SCStream") == nil) {
            return NULL;
        }
        @autoreleasepool {
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            RooftopAsyncResult *contentBox = [[RooftopAsyncResult alloc] init];
            [SCShareableContent
                getShareableContentExcludingDesktopWindows:NO
                                       onScreenWindowsOnly:NO
                                         completionHandler:^(SCShareableContent *content,
                                                             NSError *error) {
                                             contentBox.value = content;
                                             contentBox.error = error;
                                             dispatch_semaphore_signal(sem);
                                         }];
            if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) !=
                0) {
                return NULL;
            }
            SCShareableContent *content = (SCShareableContent *)contentBox.value;
            if (contentBox.error != nil || content == nil || content.displays.count == 0) {
                return NULL;
            }

            SCDisplay *display = content.displays.firstObject;
            SCContentFilter *filter = nil;
            if (only_pid > 0) {
                NSArray<SCRunningApplication *> *apps = rooftop_app_tree(content, (pid_t)only_pid);
                if (apps.count == 0) {
                    // The app is gone or not shareable: same as ScreenCaptureKit unavailable.
                    return NULL;
                }
                filter = [[SCContentFilter alloc] initWithDisplay:display
                                            includingApplications:apps
                                                 exceptingWindows:@[]];
            } else {
                filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
            }

            SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
            cfg.capturesAudio = YES;
            cfg.excludesCurrentProcessAudio = YES;
            cfg.sampleRate = 48000;
            cfg.channelCount = 2;
            cfg.width = 2;
            cfg.height = 2;
            cfg.minimumFrameInterval = CMTimeMake(1, 1);

            RooftopMacAudioDelegate *delegate = [[RooftopMacAudioDelegate alloc] init];
            atomic_init(&delegate->stopped, 0);
            atomic_init(&delegate->stopReason, 0);
            delegate->cb = cb;
            delegate->ctx = ctx;
            delegate->scratch = NULL;
            delegate->scratchCap = 0;

            dispatch_queue_t audioQueue =
                dispatch_queue_create("gg.rooftop.screen-audio", DISPATCH_QUEUE_SERIAL);
            SCStream *stream = [[SCStream alloc] initWithFilter:filter
                                                  configuration:cfg
                                                       delegate:delegate];
            NSError *addErr = nil;
            if (![stream addStreamOutput:delegate
                                    type:SCStreamOutputTypeAudio
                      sampleHandlerQueue:audioQueue
                                   error:&addErr] ||
                addErr != nil) {
                return NULL;
            }
            // Attach a silent screen sink on the same delegate so ScreenCaptureKit never spams
            // "stream output NOT found" for the 2x2 1fps companion video ticks.
            NSError *vidErr = nil;
            (void)[stream addStreamOutput:delegate
                                     type:SCStreamOutputTypeScreen
                       sampleHandlerQueue:audioQueue
                                    error:&vidErr];

            dispatch_semaphore_t startSem = dispatch_semaphore_create(0);
            RooftopAsyncResult *startBox = [[RooftopAsyncResult alloc] init];
            [stream startCaptureWithCompletionHandler:^(NSError *error) {
                startBox.error = error;
                dispatch_semaphore_signal(startSem);
            }];
            if (dispatch_semaphore_wait(startSem,
                                        dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) != 0 ||
                startBox.error != nil) {
                atomic_store(&delegate->stopped, 1);
                dispatch_semaphore_t abortSem = dispatch_semaphore_create(0);
                [stream stopCaptureWithCompletionHandler:^(NSError *err) {
                    (void)err;
                    dispatch_semaphore_signal(abortSem);
                }];
                (void)dispatch_semaphore_wait(
                    abortSem, dispatch_time(DISPATCH_TIME_NOW, 1000 * NSEC_PER_MSEC));
                NSError *rmErr = nil;
                (void)[stream removeStreamOutput:delegate type:SCStreamOutputTypeAudio error:&rmErr];
                (void)[stream removeStreamOutput:delegate type:SCStreamOutputTypeScreen error:&rmErr];
                dispatch_sync(audioQueue, ^{
                    delegate->cb = NULL;
                    delegate->ctx = NULL;
                });
                return NULL;
            }

            RooftopMacAudioSession *session = [[RooftopMacAudioSession alloc] init];
            session.stream = stream;
            session.delegate = delegate;
            session.audioQueue = audioQueue;
            return (void *)CFBridgingRetain(session);
        }
    }
    return NULL;
}

int rooftop_mac_screen_audio_stop_state(void *handle) {
    if (handle == NULL) {
        return 1;
    }
    if (@available(macOS 13.0, *)) {
        RooftopMacAudioSession *session = (__bridge RooftopMacAudioSession *)handle;
        return atomic_load(&session.delegate->stopReason);
    }
    return 1;
}

void rooftop_mac_screen_audio_stop(void *handle) {
    if (handle == NULL) {
        return;
    }
    if (@available(macOS 13.0, *)) {
        @autoreleasepool {
            RooftopMacAudioSession *session =
                (RooftopMacAudioSession *)CFBridgingRelease(handle);
            atomic_store(&session.delegate->stopped, 1);
            dispatch_semaphore_t stopSem = dispatch_semaphore_create(0);
            [session.stream stopCaptureWithCompletionHandler:^(NSError *error) {
                (void)error;
                dispatch_semaphore_signal(stopSem);
            }];
            (void)dispatch_semaphore_wait(
                stopSem, dispatch_time(DISPATCH_TIME_NOW, 1500 * NSEC_PER_MSEC));
            NSError *rmErr = nil;
            (void)[session.stream removeStreamOutput:session.delegate
                                                type:SCStreamOutputTypeAudio
                                               error:&rmErr];
            (void)[session.stream removeStreamOutput:session.delegate
                                                type:SCStreamOutputTypeScreen
                                               error:&rmErr];
            // Drain the serial audio queue so no in-flight callback can touch Rust `ctx` after return.
            dispatch_sync(session.audioQueue, ^{
                session.delegate->cb = NULL;
                session.delegate->ctx = NULL;
            });
            session.stream = nil;
        }
    }
}
