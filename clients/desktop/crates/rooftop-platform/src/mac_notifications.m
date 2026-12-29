// Native macOS UNUserNotificationCenter bridge (macOS 12+):
// - Proper authorization check + request when running inside Rooftop.app (guards against unbundled
//   `cargo run` where UNUserNotificationCenter throws an ObjC exception).
// - UNUserNotificationCenterDelegate for foreground banners (`when_focused` / test notifications)
//   and real notification click routing back to Rust (`OsCommand::OpenNotifTarget` / `Focus`).
// - Thread & request identifier collapsing (`replace_tag`) and optional OS sound suppression.
#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

typedef void (*RooftopMacNotifClickCb)(int is_dm, const char *target_id, const char *space_url);

static RooftopMacNotifClickCb g_click_cb = NULL;

@interface RooftopMacNotifDelegate : NSObject <UNUserNotificationCenterDelegate>
@end

@implementation RooftopMacNotifDelegate

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:
             (void (^)(UNNotificationPresentationOptions options))completionHandler {
    (void)center;
    NSDictionary *info = notification.request.content.userInfo;
    BOOL suppress = [info[@"suppressSound"] boolValue];
    UNNotificationPresentationOptions opts =
        UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList;
    if (!suppress) {
        opts |= UNNotificationPresentationOptionSound;
    }
    completionHandler(opts);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))completionHandler {
    (void)center;
    RooftopMacNotifClickCb cb = g_click_cb;
    if (cb != NULL) {
        NSDictionary *info = response.notification.request.content.userInfo;
        NSNumber *isDmNum = info[@"isDm"];
        int isDm = isDmNum != nil ? [isDmNum intValue] : -1;
        NSString *targetId = [info[@"targetId"] isKindOfClass:[NSString class]] ? info[@"targetId"] : nil;
        NSString *spaceUrl = [info[@"spaceUrl"] isKindOfClass:[NSString class]] ? info[@"spaceUrl"] : nil;
        cb(isDm, targetId ? [targetId UTF8String] : NULL, spaceUrl ? [spaceUrl UTF8String] : NULL);
    }
    completionHandler();
}

@end

static RooftopMacNotifDelegate *g_delegate = nil;

static BOOL rooftop_has_bundle_id(void) {
    NSString *bid = [[NSBundle mainBundle] bundleIdentifier];
    return bid != nil && bid.length > 0;
}

static void rooftop_copy_err(char *buf, size_t cap, NSString *msg) {
    if (buf == NULL || cap == 0) return;
    const char *utf8 = msg ? [msg UTF8String] : "notification failed";
    if (utf8 == NULL) utf8 = "notification failed";
    size_t len = strlen(utf8);
    if (len >= cap) len = cap - 1;
    memcpy(buf, utf8, len);
    buf[len] = '\0';
}

// Returns 0 on success, -1 when running outside a .app bundle (caller falls back to notify-rust).
int rooftop_mac_notif_init(RooftopMacNotifClickCb cb) {
    @autoreleasepool {
        if (!rooftop_has_bundle_id()) {
            return -1;
        }
        g_click_cb = cb;
        static dispatch_once_t onceToken;
        dispatch_once(&onceToken, ^{
            g_delegate = [[RooftopMacNotifDelegate alloc] init];
            [[UNUserNotificationCenter currentNotificationCenter] setDelegate:g_delegate];
        });
        return 0;
    }
}

// Returns:
//   0  -> delivered to UNUserNotificationCenter
//  -1  -> not running in a .app bundle (caller should fall back to notify-rust)
//   1  -> delivery error (reason in err_buf)
//   2  -> notifications denied by macOS user settings (reason in err_buf)
int rooftop_mac_notif_send(const char *title_c,
                           const char *body_c,
                           const char *replace_tag_c,
                           const char *avatar_path_c,
                           int suppress_sound,
                           int is_dm,
                           const char *target_id_c,
                           const char *space_url_c,
                           int wait_auth_prompt,
                           char *err_buf,
                           size_t err_cap) {
    @autoreleasepool {
        if (!rooftop_has_bundle_id()) {
            return -1;
        }
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        if (g_delegate != nil && center.delegate == nil) {
            center.delegate = g_delegate;
        }

        // 1. Check current authorization status.
        __block UNAuthorizationStatus authStatus = UNAuthorizationStatusNotDetermined;
        dispatch_semaphore_t statusSem = dispatch_semaphore_create(0);
        [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            authStatus = settings.authorizationStatus;
            dispatch_semaphore_signal(statusSem);
        }];
        dispatch_semaphore_wait(statusSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC)));

        if (authStatus == UNAuthorizationStatusDenied) {
            rooftop_copy_err(err_buf, err_cap, @"Notifications denied in macOS System Settings");
            return 2;
        }

        if (authStatus == UNAuthorizationStatusNotDetermined) {
            __block BOOL granted = NO;
            __block NSError *authErr = nil;
            dispatch_semaphore_t authSem = dispatch_semaphore_create(0);
            [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge)
                                  completionHandler:^(BOOL ok, NSError *error) {
                                      granted = ok;
                                      authErr = error;
                                      dispatch_semaphore_signal(authSem);
                                  }];
            int64_t waitSecs = wait_auth_prompt ? 30 : 15;
            long timedOut = dispatch_semaphore_wait(authSem, dispatch_time(DISPATCH_TIME_NOW, waitSecs * NSEC_PER_SEC));
            if (timedOut != 0) {
                rooftop_copy_err(err_buf, err_cap, @"Notification permission prompt timed out");
                return 1;
            }
            if (!granted) {
                rooftop_copy_err(
                    err_buf,
                    err_cap,
                    authErr ? authErr.localizedDescription : @"Notifications denied in macOS System Settings"
                );
                return 2;
            }
        }

        // 2. Build & submit UNNotificationRequest.
        UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
        NSString *titleStr = (title_c && title_c[0]) ? [NSString stringWithUTF8String:title_c] : nil;
        NSString *bodyStr = (body_c && body_c[0]) ? [NSString stringWithUTF8String:body_c] : nil;
        content.title = titleStr ?: @"Rooftop";
        content.body = bodyStr ?: @"New message";
        if (!suppress_sound) {
            content.sound = [UNNotificationSound defaultSound];
        }
        if (replace_tag_c && replace_tag_c[0]) {
            content.threadIdentifier = [NSString stringWithUTF8String:replace_tag_c];
        } else {
            content.threadIdentifier = @"rooftop";
        }
        if (avatar_path_c && avatar_path_c[0]) {
            NSString *srcPath = [NSString stringWithUTF8String:avatar_path_c];
            if (srcPath != nil && [[NSFileManager defaultManager] fileExistsAtPath:srcPath]) {
                // UNNotificationAttachment moves the file out of its source folder, so hand it a unique temp copy.
                NSString *ext = [[srcPath pathExtension] lowercaseString];
                if (ext.length == 0) ext = @"png";
                NSString *tmpName = [NSString stringWithFormat:@"rooftop-notif-%@.%@", [[NSUUID UUID] UUIDString], ext];
                NSString *tmpPath = [NSTemporaryDirectory() stringByAppendingPathComponent:tmpName];
                NSURL *srcUrl = [NSURL fileURLWithPath:srcPath];
                NSURL *tmpUrl = [NSURL fileURLWithPath:tmpPath];
                if ([[NSFileManager defaultManager] copyItemAtURL:srcUrl toURL:tmpUrl error:nil]) {
                    UNNotificationAttachment *att =
                        [UNNotificationAttachment attachmentWithIdentifier:@"avatar" URL:tmpUrl options:nil error:nil];
                    if (att != nil) {
                        content.attachments = @[att];
                    } else {
                        [[NSFileManager defaultManager] removeItemAtURL:tmpUrl error:nil];
                    }
                }
            }
        }
        NSMutableDictionary *info = [NSMutableDictionary dictionary];
        info[@"suppressSound"] = @(suppress_sound != 0);
        info[@"isDm"] = @(is_dm);
        if (target_id_c && target_id_c[0]) {
            info[@"targetId"] = [NSString stringWithUTF8String:target_id_c];
        }
        if (space_url_c && space_url_c[0]) {
            info[@"spaceUrl"] = [NSString stringWithUTF8String:space_url_c];
        }
        content.userInfo = info;

        NSString *identifier = (replace_tag_c && replace_tag_c[0])
            ? [NSString stringWithUTF8String:replace_tag_c]
            : [[NSUUID UUID] UUIDString];
        UNNotificationRequest *req =
            [UNNotificationRequest requestWithIdentifier:identifier content:content trigger:nil];

        __block NSError *addErr = nil;
        dispatch_semaphore_t addSem = dispatch_semaphore_create(0);
        [center addNotificationRequest:req withCompletionHandler:^(NSError *error) {
            addErr = error;
            dispatch_semaphore_signal(addSem);
        }];
        long addTimedOut = dispatch_semaphore_wait(addSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC)));
        if (addTimedOut != 0) {
            rooftop_copy_err(err_buf, err_cap, @"UNUserNotificationCenter delivery timed out");
            return 1;
        }
        if (addErr != nil) {
            rooftop_copy_err(err_buf, err_cap, addErr.localizedDescription);
            return 1;
        }
        return 0;
    }
}

void rooftop_mac_notif_remove(const char *tag_c) {
    @autoreleasepool {
        if (!rooftop_has_bundle_id() || tag_c == NULL || tag_c[0] == '\0') {
            return;
        }
        NSString *ident = [NSString stringWithUTF8String:tag_c];
        if (ident == nil || ident.length == 0) {
            return;
        }
        NSArray<NSString *> *ids = @[ident];
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        [center removeDeliveredNotificationsWithIdentifiers:ids];
        [center removePendingNotificationRequestsWithIdentifiers:ids];
    }
}
