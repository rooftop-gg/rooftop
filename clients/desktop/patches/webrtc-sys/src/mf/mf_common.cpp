#if defined(_WIN32)

#include "mf_common.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <vector>

#include "mf_h264_decoder_impl.h"
#include "modules/video_coding/include/video_error_codes.h"
#include "rtc_base/logging.h"

namespace livekit_ffi {

// Exact GUID definitions from Windows SDK codecapi.h (avoids any missing strmiids symbol).
const GUID kCodecApiAvLowLatencyMode = {STATIC_CODECAPI_AVLowLatencyMode};
const GUID kCodecApiAvEncCommonRealTime = {STATIC_CODECAPI_AVEncCommonRealTime};
const GUID kCodecApiAvEncCommonRateControlMode = {
    STATIC_CODECAPI_AVEncCommonRateControlMode};
const GUID kCodecApiAvEncCommonMeanBitRate = {
    STATIC_CODECAPI_AVEncCommonMeanBitRate};
const GUID kCodecApiAvEncCommonMaxBitRate = {
    STATIC_CODECAPI_AVEncCommonMaxBitRate};
const GUID kCodecApiAvEncCommonQualityVsSpeed = {
    STATIC_CODECAPI_AVEncCommonQualityVsSpeed};
const GUID kCodecApiAvEncVideoForceKeyFrame = {
    STATIC_CODECAPI_AVEncVideoForceKeyFrame};
const GUID kCodecApiAvEncMpvDefaultBPictureCount = {
    STATIC_CODECAPI_AVEncMPVDefaultBPictureCount};
const GUID kCodecApiAvEncMpvGopSize = {STATIC_CODECAPI_AVEncMPVGOPSize};
const GUID kCodecApiAvEncH264CabacEnable = {
    STATIC_CODECAPI_AVEncH264CABACEnable};
const GUID kCodecApiAvDecVideoAccelerationH264 = {
    STATIC_CODECAPI_AVDecVideoAcceleration_H264};

// CLSID_CMSH264DecoderMFT ({62CE7E72-4C71-4D20-B15D-452831A87D9D}), Windows inbox DXVA2/D3D11 H.264 decoder.
const GUID kClsidMsH264DecoderMft = {
    0x62CE7E72,
    0x4C71,
    0x4D20,
    {0xB1, 0x5D, 0x45, 0x28, 0x31, 0xA8, 0x7D, 0x9D}};

void LogDriverException(const char* where) {
  RTC_LOG(LS_ERROR) << "MediaFoundation " << where
                    << ": the graphics driver let out a C++ exception.";
}

ScopedComInit::ScopedComInit() {
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (SUCCEEDED(hr)) {
    ok_ = true;
    should_uninit_ = true;
  } else if (hr == RPC_E_CHANGED_MODE) {
    // Thread already has an STA apartment; COM is usable and must not be torn down by us.
    ok_ = true;
    should_uninit_ = false;
  } else {
    ok_ = false;
    should_uninit_ = false;
  }
}

ScopedComInit::~ScopedComInit() {
  if (should_uninit_) {
    CoUninitialize();
  }
}

namespace {

MfPlatApi g_mfplat_api;
bool g_mfplat_ready = false;

template <typename Fn>
bool LoadMfProc(HMODULE mod, const char* name, Fn* out) {
  FARPROC sym = GetProcAddress(mod, name);
  if (!sym) return false;
  *out = reinterpret_cast<Fn>(sym);
  return true;
}

}  // namespace

bool EnsureMfStarted() {
  static std::once_flag once;
  std::call_once(once, [] {
    ScopedComInit com;
    HMODULE mod =
        LoadLibraryExW(L"mfplat.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!mod) {
      RTC_LOG(LS_INFO)
          << "mfplat.dll unavailable (e.g. Windows N/KN without Media Feature "
             "Pack); MediaFoundation HW codecs disabled.";
      return;
    }
    MfPlatApi api;
    const bool ok =
        LoadMfProc(mod, "MFStartup", &api.startup) &&
        LoadMfProc(mod, "MFTEnumEx", &api.mft_enum_ex) &&
        LoadMfProc(mod, "MFCreateDXGIDeviceManager",
                   &api.create_dxgi_device_manager) &&
        LoadMfProc(mod, "MFCreateAttributes", &api.create_attributes) &&
        LoadMfProc(mod, "MFCreateMediaType", &api.create_media_type) &&
        LoadMfProc(mod, "MFCreateSample", &api.create_sample) &&
        LoadMfProc(mod, "MFCreateMemoryBuffer", &api.create_memory_buffer) &&
        LoadMfProc(mod, "MFCreate2DMediaBuffer", &api.create_2d_media_buffer) &&
        LoadMfProc(mod, "MFCreateDXGISurfaceBuffer",
                   &api.create_dxgi_surface_buffer);
    if (!ok) {
      RTC_LOG(LS_WARNING)
          << "mfplat.dll missing required entry points; HW codecs disabled.";
      FreeLibrary(mod);
      return;
    }
    LoadMfProc(mod, "MFTEnum2", &api.mft_enum2);
    HRESULT hr = api.startup(MF_VERSION, MFSTARTUP_LITE);
    if (SUCCEEDED(hr)) {
      g_mfplat_api = api;
      g_mfplat_ready = true;
    } else {
      RTC_LOG(LS_WARNING) << "MFStartup(MFSTARTUP_LITE) failed: hr=0x"
                          << std::hex << hr;
      FreeLibrary(mod);
    }
  });
  return g_mfplat_ready;
}

const MfPlatApi* GetMfPlatApi() {
  return EnsureMfStarted() ? &g_mfplat_api : nullptr;
}

namespace {

// Real graphics cards only, in the system's order (the main display's first).
std::vector<MfComPtr<IDXGIAdapter1>> HardwareAdapters() {
  std::vector<MfComPtr<IDXGIAdapter1>> out;
  MfComPtr<IDXGIFactory1> factory;
  if (FAILED(CreateDXGIFactory1(__uuidof(IDXGIFactory1), factory.PutVoid())) ||
      !factory) {
    return out;
  }
  for (UINT i = 0;; ++i) {
    MfComPtr<IDXGIAdapter1> adapter;
    if (FAILED(factory->EnumAdapters1(i, adapter.Put())) || !adapter) break;
    DXGI_ADAPTER_DESC1 desc = {};
    if (FAILED(adapter->GetDesc1(&desc)) ||
        (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0) {
      continue;
    }
    out.push_back(std::move(adapter));
  }
  return out;
}

bool SameLuid(const LUID& a, const LUID& b) {
  return a.LowPart == b.LowPart && a.HighPart == b.HighPart;
}

std::mutex g_last_failure_mutex;
std::string g_last_failure;

}  // namespace

void SetLastMfEncoderFailure(const std::string& name,
                             const char* stage,
                             HRESULT hr) {
  char code[16];
  snprintf(code, sizeof(code), "0x%08lx", static_cast<unsigned long>(hr));
  std::lock_guard<std::mutex> lock(g_last_failure_mutex);
  g_last_failure = std::string(stage) + " " + code + " (" + name + ")";
}

bool MfDxgiDevice::Initialize(const LUID* adapter_luid) {
  Reset();
  MfComPtr<IDXGIAdapter1> adapter;
  if (adapter_luid) {
    for (auto& one : HardwareAdapters()) {
      DXGI_ADAPTER_DESC1 desc = {};
      if (SUCCEEDED(one->GetDesc1(&desc)) &&
          SameLuid(desc.AdapterLuid, *adapter_luid)) {
        adapter = one;
        break;
      }
    }
    if (!adapter) return false;
  }
  // A given adapter requires the UNKNOWN driver type.
  const D3D_DRIVER_TYPE driver_type =
      adapter ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE;
  const D3D_FEATURE_LEVEL levels[] = {
      D3D_FEATURE_LEVEL_11_1,
      D3D_FEATURE_LEVEL_11_0,
      D3D_FEATURE_LEVEL_10_1,
      D3D_FEATURE_LEVEL_10_0,
  };
  D3D_FEATURE_LEVEL chosen_level = D3D_FEATURE_LEVEL_11_0;
  UINT flags = D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT;
  HRESULT hr = D3D11CreateDevice(
      adapter.Get(), driver_type, nullptr, flags, levels,
      static_cast<UINT>(sizeof(levels) / sizeof(levels[0])), D3D11_SDK_VERSION,
      device.Put(), &chosen_level, context.Put());
  if (FAILED(hr)) {
    // Retry without D3D_FEATURE_LEVEL_11_1 for older WDDM drivers.
    hr = D3D11CreateDevice(
        adapter.Get(), driver_type, nullptr, flags, &levels[1],
        static_cast<UINT>(sizeof(levels) / sizeof(levels[0]) - 1),
        D3D11_SDK_VERSION, device.Put(), &chosen_level, context.Put());
  }
  if (FAILED(hr) || !device || !context) {
    RTC_LOG(LS_WARNING) << "D3D11CreateDevice(VIDEO_SUPPORT) failed: hr=0x"
                        << std::hex << hr;
    Reset();
    return false;
  }

  MfComPtr<ID3D10Multithread> multithread;
  if (SUCCEEDED(device.As(&multithread)) && multithread) {
    multithread->SetMultithreadProtected(TRUE);
  }

  const MfPlatApi* mf = GetMfPlatApi();
  if (!mf) {
    Reset();
    return false;
  }

  hr = mf->create_dxgi_device_manager(&reset_token, manager.Put());
  if (FAILED(hr) || !manager) {
    RTC_LOG(LS_WARNING) << "MFCreateDXGIDeviceManager failed: hr=0x" << std::hex
                        << hr;
    Reset();
    return false;
  }

  hr = manager->ResetDevice(device.Get(), reset_token);
  if (FAILED(hr)) {
    RTC_LOG(LS_WARNING) << "IMFDXGIDeviceManager::ResetDevice failed: hr=0x"
                        << std::hex << hr;
    Reset();
    return false;
  }

  return true;
}

void MfDxgiDevice::Reset() {
  manager.Reset();
  context.Reset();
  device.Reset();
  reset_token = 0;
}

MfAsyncEventQueue::MfAsyncEventQueue() = default;

MfAsyncEventQueue::~MfAsyncEventQueue() {
  Stop();
}

bool MfAsyncEventQueue::Start(IMFMediaEventGenerator* gen) {
  if (!gen) return false;
  MfComPtr<IMFMediaEventGenerator> gen_local;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    gen->AddRef();
    gen_ = MfComPtr<IMFMediaEventGenerator>(gen);
    gen_local = gen_;
    stopped_ = false;
    need_input_count_ = 0;
    have_output_count_ = 0;
    stream_change_ = false;
    last_error_ = S_OK;
  }
  // Never call BeginGetEvent while holding mutex_: some IHV MFTs invoke Invoke() synchronously.
  return ScheduleNext(gen_local);
}

void MfAsyncEventQueue::Stop() {
  MfComPtr<IMFMediaEventGenerator> old_gen;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    stopped_ = true;
    old_gen = std::move(gen_);
  }
  cv_.notify_all();
  old_gen.Reset();
}

bool MfAsyncEventQueue::ScheduleNext(
    const MfComPtr<IMFMediaEventGenerator>& gen) {
  if (!gen) return false;
  HRESULT hr = gen->BeginGetEvent(this, nullptr);
  if (FAILED(hr)) {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (!stopped_) {
        last_error_ = hr;
        stopped_ = true;
      }
    }
    cv_.notify_all();
    return false;
  }
  return true;
}

bool MfAsyncEventQueue::ConsumeNeedInput(int timeout_ms) {
  std::unique_lock<std::mutex> lock(mutex_);
  const bool ready = cv_.wait_for(
      lock, std::chrono::milliseconds(timeout_ms), [&] {
        return need_input_count_ > 0 || stopped_ || FAILED(last_error_);
      });
  if (ready && need_input_count_ > 0) {
    need_input_count_ -= 1;
    return true;
  }
  return false;
}

bool MfAsyncEventQueue::TryConsumeHaveOutput() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (have_output_count_ > 0) {
    have_output_count_ -= 1;
    return true;
  }
  return false;
}

bool MfAsyncEventQueue::WaitForHaveOutput(int timeout_ms) {
  std::unique_lock<std::mutex> lock(mutex_);
  const bool ready = cv_.wait_for(
      lock, std::chrono::milliseconds(timeout_ms), [&] {
        return have_output_count_ > 0 || stream_change_ || stopped_ ||
               FAILED(last_error_);
      });
  if (ready && have_output_count_ > 0) {
    have_output_count_ -= 1;
    return true;
  }
  return false;
}

bool MfAsyncEventQueue::TakeStreamChange() {
  std::lock_guard<std::mutex> lock(mutex_);
  bool was = stream_change_;
  stream_change_ = false;
  return was;
}

bool MfAsyncEventQueue::HasError() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return FAILED(last_error_);
}

HRESULT MfAsyncEventQueue::LastError() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return last_error_;
}

STDMETHODIMP MfAsyncEventQueue::QueryInterface(REFIID riid, void** ppv) {
  if (!ppv) return E_POINTER;
  if (riid == __uuidof(IUnknown) || riid == __uuidof(IMFAsyncCallback)) {
    *ppv = static_cast<IMFAsyncCallback*>(this);
    AddRef();
    return S_OK;
  }
  *ppv = nullptr;
  return E_NOINTERFACE;
}

STDMETHODIMP_(ULONG) MfAsyncEventQueue::AddRef() {
  return ref_count_.fetch_add(1, std::memory_order_relaxed) + 1;
}

STDMETHODIMP_(ULONG) MfAsyncEventQueue::Release() {
  ULONG count = ref_count_.fetch_sub(1, std::memory_order_acq_rel) - 1;
  if (count == 0) {
    delete this;
  }
  return count;
}

STDMETHODIMP MfAsyncEventQueue::GetParameters(DWORD* flags, DWORD* queue) {
  if (flags) *flags = 0;
  if (queue) *queue = MFASYNC_CALLBACK_QUEUE_MULTITHREADED;
  return S_OK;
}

STDMETHODIMP MfAsyncEventQueue::Invoke(IMFAsyncResult* result) {
  MfComPtr<IMFMediaEventGenerator> gen_local;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (stopped_ || !gen_) {
      return S_OK;
    }
    gen_local = gen_;
  }

  MfComPtr<IMFMediaEvent> event;
  HRESULT hr = gen_local->EndGetEvent(result, event.Put());
  if (FAILED(hr) || !event) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!stopped_) {
      last_error_ = FAILED(hr) ? hr : E_FAIL;
      stopped_ = true;
    }
    cv_.notify_all();
    return S_OK;
  }

  MediaEventType type = MEUnknown;
  HRESULT event_status = S_OK;
  event->GetType(&type);
  event->GetStatus(&event_status);

  bool should_schedule = false;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (stopped_) {
      return S_OK;
    }
    if (FAILED(event_status)) {
      last_error_ = event_status;
      stopped_ = true;
      cv_.notify_all();
      return S_OK;
    }
    switch (type) {
      case METransformNeedInput:
        need_input_count_ += 1;
        break;
      case METransformHaveOutput:
        have_output_count_ += 1;
        break;
      case METransformDrainComplete:
        break;
      case MEError:
        last_error_ = FAILED(event_status) ? event_status : E_FAIL;
        stopped_ = true;
        break;
      default:
        break;
    }
    should_schedule = !stopped_ && static_cast<bool>(gen_);
  }
  cv_.notify_all();
  if (should_schedule) {
    ScheduleNext(gen_local);
  }
  return S_OK;
}

namespace {

std::string WideToUtf8(const wchar_t* wide) {
  if (!wide || !*wide) return {};
  int needed = WideCharToMultiByte(CP_UTF8, 0, wide, -1, nullptr, 0, nullptr,
                                   nullptr);
  if (needed <= 1) return {};
  std::string out(static_cast<size_t>(needed - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide, -1, out.data(), needed, nullptr,
                      nullptr);
  return out;
}

std::string ReadFriendlyName(IMFActivate* activate) {
  wchar_t* name = nullptr;
  UINT32 len = 0;
  if (SUCCEEDED(activate->GetAllocatedString(MFT_FRIENDLY_NAME_Attribute, &name,
                                             &len)) &&
      name) {
    std::string utf8 = WideToUtf8(name);
    CoTaskMemFree(name);
    return utf8;
  }
  return "Unknown HW MFT";
}

bool IsLikelySoftwareMftName(const std::string& name) {
  // Never accidentally select Microsoft's CPU software encoder/decoder MFT.
  return name.find("Microsoft H264 Video Encoder") != std::string::npos ||
         name.find("Microsoft H264 Video Decoder") != std::string::npos ||
         name.find("Microsoft Video Decoder") != std::string::npos;
}

}  // namespace

void ActivatedMft::Shutdown() {
  if (transform) {
    // Rooftop: an asynchronous MFT must be told to stop by whoever used it. Without it Intel's keeps
    // itself alive through the event it still owes us (BeginGetEvent), and is never freed: ShutdownObject
    // does not undo that.
    MfComPtr<IMFShutdown> shutdown;
    if (SUCCEEDED(transform.As(&shutdown)) && shutdown) shutdown->Shutdown();
  }
  transform.Reset();
  if (activate) {
    activate->ShutdownObject();
    activate.Reset();
  }
  friendly_name.clear();
}

#ifdef LIVEKIT_TEST
namespace {

// An encoder as Intel's behaves: it holds itself until told to stop.
class StubbornMft : public IMFTransform, public IMFShutdown {
 public:
  explicit StubbornMft(bool* gone) : gone_(gone) { AddRef(); }
  virtual ~StubbornMft() { *gone_ = true; }

  STDMETHODIMP QueryInterface(REFIID riid, void** out) override {
    if (riid == __uuidof(IMFShutdown)) {
      *out = static_cast<IMFShutdown*>(this);
    } else if (riid == __uuidof(IUnknown) || riid == __uuidof(IMFTransform)) {
      *out = static_cast<IMFTransform*>(this);
    } else {
      *out = nullptr;
      return E_NOINTERFACE;
    }
    AddRef();
    return S_OK;
  }
  STDMETHODIMP_(ULONG) AddRef() override { return ++refs_; }
  STDMETHODIMP_(ULONG) Release() override {
    const ULONG left = --refs_;
    if (left == 0) delete this;
    return left;
  }

  STDMETHODIMP Shutdown() override {
    if (!stopped_) {
      stopped_ = true;
      Release();
    }
    return S_OK;
  }
  STDMETHODIMP GetShutdownStatus(MFSHUTDOWN_STATUS*) override { return E_NOTIMPL; }

  STDMETHODIMP GetStreamLimits(DWORD*, DWORD*, DWORD*, DWORD*) override { return E_NOTIMPL; }
  STDMETHODIMP GetStreamCount(DWORD*, DWORD*) override { return E_NOTIMPL; }
  STDMETHODIMP GetStreamIDs(DWORD, DWORD*, DWORD, DWORD*) override { return E_NOTIMPL; }
  STDMETHODIMP GetInputStreamInfo(DWORD, MFT_INPUT_STREAM_INFO*) override { return E_NOTIMPL; }
  STDMETHODIMP GetOutputStreamInfo(DWORD, MFT_OUTPUT_STREAM_INFO*) override { return E_NOTIMPL; }
  STDMETHODIMP GetAttributes(IMFAttributes**) override { return E_NOTIMPL; }
  STDMETHODIMP GetInputStreamAttributes(DWORD, IMFAttributes**) override { return E_NOTIMPL; }
  STDMETHODIMP GetOutputStreamAttributes(DWORD, IMFAttributes**) override { return E_NOTIMPL; }
  STDMETHODIMP DeleteInputStream(DWORD) override { return E_NOTIMPL; }
  STDMETHODIMP AddInputStreams(DWORD, DWORD*) override { return E_NOTIMPL; }
  STDMETHODIMP GetInputAvailableType(DWORD, DWORD, IMFMediaType**) override { return E_NOTIMPL; }
  STDMETHODIMP GetOutputAvailableType(DWORD, DWORD, IMFMediaType**) override { return E_NOTIMPL; }
  STDMETHODIMP SetInputType(DWORD, IMFMediaType*, DWORD) override { return E_NOTIMPL; }
  STDMETHODIMP SetOutputType(DWORD, IMFMediaType*, DWORD) override { return E_NOTIMPL; }
  STDMETHODIMP GetInputCurrentType(DWORD, IMFMediaType**) override { return E_NOTIMPL; }
  STDMETHODIMP GetOutputCurrentType(DWORD, IMFMediaType**) override { return E_NOTIMPL; }
  STDMETHODIMP GetInputStatus(DWORD, DWORD*) override { return E_NOTIMPL; }
  STDMETHODIMP GetOutputStatus(DWORD*) override { return E_NOTIMPL; }
  STDMETHODIMP SetOutputBounds(LONGLONG, LONGLONG) override { return E_NOTIMPL; }
  STDMETHODIMP ProcessEvent(DWORD, IMFMediaEvent*) override { return E_NOTIMPL; }
  STDMETHODIMP ProcessMessage(MFT_MESSAGE_TYPE, ULONG_PTR) override { return E_NOTIMPL; }
  STDMETHODIMP ProcessInput(DWORD, IMFSample*, DWORD) override { return E_NOTIMPL; }
  STDMETHODIMP ProcessOutput(DWORD, DWORD, MFT_OUTPUT_DATA_BUFFER*, DWORD*) override {
    return E_NOTIMPL;
  }

 private:
  std::atomic<ULONG> refs_{1};
  bool stopped_ = false;
  bool* gone_;
};

// A driver that lets a C++ exception out at every step.
class ThrowingMft final : public StubbornMft {
 public:
  using StubbornMft::StubbornMft;
  STDMETHODIMP ProcessMessage(MFT_MESSAGE_TYPE, ULONG_PTR) override { throw 1; }
  STDMETHODIMP ProcessInput(DWORD, IMFSample*, DWORD) override { throw 1; }
};

class NoPicture final : public webrtc::DecodedImageCallback {
 public:
  int32_t Decoded(webrtc::VideoFrame&) override { return 0; }
};

}  // namespace

// What a share does when the card's driver throws: 1 it goes on, asking for a whole picture, 2 on the
// processor, 4 with nothing of that driver left, and 8 the next share does not try the card again.
extern "C" int rooftop_throwing_driver_for_test() {
  bool gone = false;
  NoPicture sink;
  webrtc::VideoDecoder::Settings settings;
  settings.set_codec_type(webrtc::kVideoCodecH264);
  webrtc::MfH264DecoderImpl decoder;
  decoder.RegisterDecodeCompleteCallback(&sink);
  if (!decoder.Configure(settings)) return -1;
  decoder.UseCardForTest(MfComPtr<IMFTransform>(new ThrowingMft(&gone)));

  const uint8_t idr[] = {0, 0, 0, 1, 0x65, 0x88, 0x84, 0x10};
  webrtc::EncodedImage picture;
  picture.SetEncodedData(webrtc::EncodedImageBuffer::Create(idr, sizeof(idr)));
  picture._frameType = webrtc::VideoFrameType::kVideoFrameKey;
  const int32_t rc = decoder.Decode(picture, false, 0);
  int seen = rc == WEBRTC_VIDEO_CODEC_OK_REQUEST_KEYFRAME ? 1 : 0;
  if (!decoder.GetDecoderInfo().is_hardware_accelerated) seen |= 2;
  if (gone) seen |= 4;
  webrtc::MfH264DecoderImpl next;
  if (next.Configure(settings) &&
      !next.GetDecoderInfo().is_hardware_accelerated) {
    seen |= 8;
  }
  return seen;
}

// True when nothing of an encoder is left once it is closed.
extern "C" bool rooftop_closed_encoder_is_gone_for_test() {
  bool gone = false;
  ActivatedMft mft;
  mft.transform = MfComPtr<IMFTransform>(new StubbornMft(&gone));
  mft.Shutdown();
  return gone;
}
#endif

namespace {

void AppendCandidates(IMFActivate** activates,
                      UINT32 count,
                      const LUID* luid,
                      std::vector<HardwareMftCandidate>* out) {
  for (UINT32 i = 0; i < count; ++i) {
    if (!activates[i]) continue;
    HardwareMftCandidate cand;
    // Takes over the reference the enumeration gave.
    cand.activate = MfComPtr<IMFActivate>(activates[i]);
    cand.friendly_name = ReadFriendlyName(activates[i]);
    if (IsLikelySoftwareMftName(cand.friendly_name)) continue;
    if (luid) {
      cand.has_adapter = true;
      cand.adapter_luid = *luid;
    }
    out->push_back(std::move(cand));
  }
  CoTaskMemFree(activates);
}

}  // namespace

std::vector<HardwareMftCandidate> ListHardwareMfts(
    const GUID& category,
    const MFT_REGISTER_TYPE_INFO* input_type,
    const MFT_REGISTER_TYPE_INFO* output_type) {
  std::vector<HardwareMftCandidate> out;
  ScopedComInit com;
  const MfPlatApi* mf = GetMfPlatApi();
  if (!com.Succeeded() || !mf) return out;
  const UINT32 flags = MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER;

  if (mf->mft_enum2) {
    for (auto& adapter : HardwareAdapters()) {
      DXGI_ADAPTER_DESC1 desc = {};
      if (FAILED(adapter->GetDesc1(&desc))) continue;
      MfComPtr<IMFAttributes> attrs;
      if (FAILED(mf->create_attributes(attrs.Put(), 1)) || !attrs ||
          FAILED(attrs->SetBlob(MFT_ENUM_ADAPTER_LUID,
                                reinterpret_cast<const UINT8*>(&desc.AdapterLuid),
                                sizeof(LUID)))) {
        continue;
      }
      IMFActivate** activates = nullptr;
      UINT32 count = 0;
      if (SUCCEEDED(mf->mft_enum2(category, flags, input_type, output_type,
                                  attrs.Get(), &activates, &count)) &&
          activates) {
        AppendCandidates(activates, count, &desc.AdapterLuid, &out);
      }
    }
  }

  IMFActivate** activates = nullptr;
  UINT32 count = 0;
  if (SUCCEEDED(mf->mft_enum_ex(category, flags, input_type, output_type,
                                &activates, &count)) &&
      activates) {
    AppendCandidates(activates, count, nullptr, &out);
  }
  return out;
}

bool ActivateHardwareMft(const GUID& category,
                         const MFT_REGISTER_TYPE_INFO* input_type,
                         const MFT_REGISTER_TYPE_INFO* output_type,
                         ActivatedMft* out) {
  if (!out) return false;
  out->Shutdown();

  ScopedComInit com;
  const MfPlatApi* mf = GetMfPlatApi();
  if (!com.Succeeded() || !mf) {
    return false;
  }

  IMFActivate** activates = nullptr;
  UINT32 count = 0;
  const UINT32 flags = MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER;
  HRESULT hr = mf->mft_enum_ex(category, flags, input_type, output_type,
                               &activates, &count);
  if (FAILED(hr) || !activates || count == 0) {
    if (activates) CoTaskMemFree(activates);
    return false;
  }

  bool found = false;
  for (UINT32 i = 0; i < count; ++i) {
    IMFActivate* act = activates[i];
    if (!act) continue;
    std::string name = ReadFriendlyName(act);
    if (IsLikelySoftwareMftName(name)) {
      continue;
    }
    MfComPtr<IMFTransform> transform;
    hr = act->ActivateObject(__uuidof(IMFTransform), transform.PutVoid());
    if (SUCCEEDED(hr) && transform) {
      act->AddRef();
      out->activate = MfComPtr<IMFActivate>(act);
      out->transform = std::move(transform);
      out->friendly_name = std::move(name);
      found = true;
      break;
    } else {
      RTC_LOG(LS_WARNING) << "Hardware MFT \"" << name
                          << "\" failed ActivateObject: hr=0x" << std::hex
                          << hr;
    }
  }

  for (UINT32 i = 0; i < count; ++i) {
    if (activates[i]) activates[i]->Release();
  }
  CoTaskMemFree(activates);
  return found;
}

bool ProbeHardwareMft(const GUID& category,
                      const MFT_REGISTER_TYPE_INFO* input_type,
                      const MFT_REGISTER_TYPE_INFO* output_type,
                      std::string* friendly_name_out) {
  ActivatedMft probe;
  if (!ActivateHardwareMft(category, input_type, output_type, &probe)) {
    return false;
  }
  if (friendly_name_out) {
    *friendly_name_out = probe.friendly_name;
  }
  probe.Shutdown();
  return true;
}

bool ActivateHardwareH264Decoder(ActivatedMft* out, MfDxgiDevice* dxgi_out) {
  if (!out || !dxgi_out) return false;
  out->Shutdown();
  dxgi_out->Reset();

  ScopedComInit com;
  if (!com.Succeeded() || !EnsureMfStarted()) {
    return false;
  }

  // 1) Try dedicated IHV hardware H.264 decoder MFTs first, if present on the system.
  MFT_REGISTER_TYPE_INFO in_info = {MFMediaType_Video, MFVideoFormat_H264};
  MFT_REGISTER_TYPE_INFO out_info = {MFMediaType_Video, MFVideoFormat_NV12};
  if (ActivateHardwareMft(MFT_CATEGORY_VIDEO_DECODER, &in_info, &out_info, out) ||
      ActivateHardwareMft(MFT_CATEGORY_VIDEO_DECODER, &in_info, nullptr, out)) {
    bool ihv_ok = true;
    MfComPtr<IMFAttributes> attrs;
    if (SUCCEEDED(out->transform->GetAttributes(attrs.Put())) && attrs) {
      // Unlock async MFTs BEFORE ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER),
      // otherwise async hardware decoders reject ProcessMessage with MF_E_TRANSFORM_ASYNC_LOCKED.
      UINT32 async_val = 0;
      if (SUCCEEDED(attrs->GetUINT32(MF_TRANSFORM_ASYNC, &async_val)) &&
          async_val != 0) {
        if (FAILED(attrs->SetUINT32(MF_TRANSFORM_ASYNC_UNLOCK, TRUE))) {
          ihv_ok = false;
        }
      }
      UINT32 d3d_val = 0;
      if (ihv_ok &&
          SUCCEEDED(attrs->GetUINT32(MF_SA_D3D11_AWARE, &d3d_val)) &&
          d3d_val != 0 && dxgi_out->Initialize()) {
        if (FAILED(out->transform->ProcessMessage(
                MFT_MESSAGE_SET_D3D_MANAGER,
                reinterpret_cast<ULONG_PTR>(dxgi_out->manager.Get())))) {
          dxgi_out->Reset();
        }
      }
    }
    if (ihv_ok) {
      return true;
    }
    out->Shutdown();
    dxgi_out->Reset();
  }

  // 2) Standard Windows 10/11 path: Microsoft's inbox H.264 Decoder MFT backed by
  // D3D11 DXVA2 hardware video acceleration (NVIDIA / AMD / Intel GPUs).
  // Require BOTH MF_SA_D3D11_AWARE and a successful MFT_MESSAGE_SET_D3D_MANAGER on a
  // hardware D3D11 video device so CPU-only VMs never masquerade as hardware decode.
  MfComPtr<IMFTransform> ms_dec;
  HRESULT hr = CoCreateInstance(kClsidMsH264DecoderMft, nullptr,
                                CLSCTX_INPROC_SERVER, __uuidof(IMFTransform),
                                ms_dec.PutVoid());
  if (FAILED(hr) || !ms_dec) {
    return false;
  }

  MfComPtr<IMFAttributes> attrs;
  UINT32 d3d11_aware = 0;
  if (FAILED(ms_dec->GetAttributes(attrs.Put())) || !attrs ||
      FAILED(attrs->GetUINT32(MF_SA_D3D11_AWARE, &d3d11_aware)) ||
      d3d11_aware == 0) {
    return false;
  }

  attrs->SetUINT32(kCodecApiAvDecVideoAccelerationH264, TRUE);
  attrs->SetUINT32(MF_LOW_LATENCY, TRUE);

  if (!dxgi_out->Initialize()) {
    return false;
  }

  hr = ms_dec->ProcessMessage(
      MFT_MESSAGE_SET_D3D_MANAGER,
      reinterpret_cast<ULONG_PTR>(dxgi_out->manager.Get()));
  if (FAILED(hr)) {
    RTC_LOG(LS_INFO) << "CMSH264DecoderMFT rejected D3D11 DXVA manager (hr=0x"
                     << std::hex << hr << "); no HW H264 decode.";
    dxgi_out->Reset();
    return false;
  }

  out->transform = std::move(ms_dec);
  out->friendly_name = "Microsoft H264 Video Decoder MFT (D3D11 DXVA)";
  return true;
}

bool ActivateSoftwareH264Decoder(ActivatedMft* out) {
  if (!out) return false;
  out->Shutdown();

  ScopedComInit com;
  if (!com.Succeeded() || !EnsureMfStarted()) {
    return false;
  }

  MfComPtr<IMFTransform> ms_dec;
  HRESULT hr = CoCreateInstance(kClsidMsH264DecoderMft, nullptr,
                                CLSCTX_INPROC_SERVER, __uuidof(IMFTransform),
                                ms_dec.PutVoid());
  if (FAILED(hr) || !ms_dec) {
    RTC_LOG(LS_WARNING) << "CMSH264DecoderMFT SW CoCreateInstance failed: hr=0x"
                        << std::hex << hr;
    return false;
  }

  MfComPtr<IMFAttributes> attrs;
  if (SUCCEEDED(ms_dec->GetAttributes(attrs.Put())) && attrs) {
    attrs->SetUINT32(kCodecApiAvDecVideoAccelerationH264, FALSE);
    attrs->SetUINT32(MF_LOW_LATENCY, TRUE);
  }

  out->transform = std::move(ms_dec);
  out->friendly_name = "Microsoft H264 Video Decoder MFT (CPU fallback)";
  return true;
}

bool ProbeHardwareH264Decoder(std::string* friendly_name_out) {
  ActivatedMft probe;
  MfDxgiDevice dxgi;
  if (!ActivateHardwareH264Decoder(&probe, &dxgi)) {
    return false;
  }
  if (friendly_name_out) {
    *friendly_name_out = probe.friendly_name;
  }
  probe.Shutdown();
  dxgi.Reset();
  return true;
}

HRESULT SetCodecApiUint32(ICodecAPI* api, const GUID& guid, uint32_t value) {
  if (!api) return E_POINTER;
  VARIANT v;
  VariantInit(&v);
  v.vt = VT_UI4;
  v.ulVal = value;
  return api->SetValue(&guid, &v);
}

HRESULT SetCodecApiBool(ICodecAPI* api, const GUID& guid, bool value) {
  if (!api) return E_POINTER;
  VARIANT v;
  VariantInit(&v);
  v.vt = VT_BOOL;
  v.boolVal = value ? VARIANT_TRUE : VARIANT_FALSE;
  return api->SetValue(&guid, &v);
}

}  // namespace livekit_ffi

// Read by the application (rooftop-rtc) when an encoder is given up: `stage 0xHRESULT (name)`,
// then forgotten.
extern "C" size_t rooftop_mf_take_encoder_failure(char* out, size_t capacity) {
  if (!out || capacity == 0) return 0;
  std::lock_guard<std::mutex> lock(livekit_ffi::g_last_failure_mutex);
  const size_t n = std::min(capacity - 1, livekit_ffi::g_last_failure.size());
  std::memcpy(out, livekit_ffi::g_last_failure.data(), n);
  out[n] = 0;
  livekit_ffi::g_last_failure.clear();
  return n;
}

#endif  // defined(_WIN32)
