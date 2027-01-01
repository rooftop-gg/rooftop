#pragma once

#if defined(_WIN32)

#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif

#include <windows.h>
#include <codecapi.h>
#include <d3d11.h>
#include <dxgi.h>
#include <icodecapi.h>
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mftransform.h>
#include <objbase.h>

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <mutex>
#include <string>
#include <vector>

namespace livekit_ffi {

void LogDriverException(const char* where);

// Rooftop: the graphics driver runs inside this process. A C++ exception it lets out would go through
// libwebrtc, which catches none, and end the app: it becomes `failed`, as any other refusal of the card.
template <typename R, typename F>
R ContainDriver(const char* where, R failed, F&& call) {
  try {
    return call();
  } catch (...) {
    LogDriverException(where);
    return failed;
  }
}

// Lightweight COM smart pointer (avoids WinRT/WRL header quirks under clang-cl/xwin).
template <typename T>
class MfComPtr {
 public:
  MfComPtr() = default;
  MfComPtr(std::nullptr_t) {}
  explicit MfComPtr(T* ptr) : ptr_(ptr) {}
  MfComPtr(const MfComPtr& other) : ptr_(other.ptr_) {
    if (ptr_) ptr_->AddRef();
  }
  MfComPtr(MfComPtr&& other) noexcept : ptr_(other.ptr_) {
    other.ptr_ = nullptr;
  }
  ~MfComPtr() { Reset(); }

  MfComPtr& operator=(std::nullptr_t) {
    Reset();
    return *this;
  }
  MfComPtr& operator=(const MfComPtr& other) {
    if (this != &other) {
      if (other.ptr_) other.ptr_->AddRef();
      if (ptr_) ptr_->Release();
      ptr_ = other.ptr_;
    }
    return *this;
  }
  MfComPtr& operator=(MfComPtr&& other) noexcept {
    if (this != &other) {
      if (ptr_) ptr_->Release();
      ptr_ = other.ptr_;
      other.ptr_ = nullptr;
    }
    return *this;
  }

  void Reset() {
    if (T* old = ptr_) {
      ptr_ = nullptr;
      old->Release();
    }
  }

  T* Get() const { return ptr_; }
  T* operator->() const { return ptr_; }
  explicit operator bool() const { return ptr_ != nullptr; }

  T** Put() {
    Reset();
    return &ptr_;
  }
  void** PutVoid() {
    Reset();
    return reinterpret_cast<void**>(&ptr_);
  }

  template <typename U>
  HRESULT As(MfComPtr<U>* out) const {
    if (!ptr_) return E_POINTER;
    return ptr_->QueryInterface(__uuidof(U), out->PutVoid());
  }

 private:
  T* ptr_ = nullptr;
};

// Initializes COM on the current thread (handles already-initialized STA/MTA cleanly).
class ScopedComInit {
 public:
  ScopedComInit();
  ~ScopedComInit();
  ScopedComInit(const ScopedComInit&) = delete;
  ScopedComInit& operator=(const ScopedComInit&) = delete;

  bool Succeeded() const { return ok_; }

 private:
  bool ok_ = false;
  bool should_uninit_ = false;
};

// Dynamically resolved entry points from mfplat.dll (zero load-time dependency on mfplat.dll
// so Windows N/KN editions without Media Feature Pack start cleanly and fall back to SW).
struct MfPlatApi {
  decltype(&::MFStartup) startup = nullptr;
  decltype(&::MFTEnumEx) mft_enum_ex = nullptr;
  // Optional: missing on some older Windows 10 builds.
  decltype(&::MFTEnum2) mft_enum2 = nullptr;
  decltype(&::MFCreateDXGIDeviceManager) create_dxgi_device_manager = nullptr;
  decltype(&::MFCreateAttributes) create_attributes = nullptr;
  decltype(&::MFCreateMediaType) create_media_type = nullptr;
  decltype(&::MFCreateSample) create_sample = nullptr;
  decltype(&::MFCreateMemoryBuffer) create_memory_buffer = nullptr;
  decltype(&::MFCreate2DMediaBuffer) create_2d_media_buffer = nullptr;
  decltype(&::MFCreateDXGISurfaceBuffer) create_dxgi_surface_buffer = nullptr;
};

// Process-wide one-shot LoadLibraryExW(L"mfplat.dll", LOAD_LIBRARY_SEARCH_SYSTEM32) + MFStartup.
bool EnsureMfStarted();
// Returns the resolved mfplat.dll dispatch table once EnsureMfStarted() succeeded (else nullptr).
const MfPlatApi* GetMfPlatApi();

// Local CodecAPI GUID constants (zero external strmiids/uuids link dependency).
extern const GUID kCodecApiAvLowLatencyMode;
extern const GUID kCodecApiAvEncCommonRealTime;
extern const GUID kCodecApiAvEncCommonRateControlMode;
extern const GUID kCodecApiAvEncCommonMeanBitRate;
extern const GUID kCodecApiAvEncCommonMaxBitRate;
extern const GUID kCodecApiAvEncCommonQualityVsSpeed;
extern const GUID kCodecApiAvEncVideoForceKeyFrame;
extern const GUID kCodecApiAvEncMpvDefaultBPictureCount;
extern const GUID kCodecApiAvEncMpvGopSize;
extern const GUID kCodecApiAvEncH264CabacEnable;
extern const GUID kCodecApiAvDecVideoAccelerationH264;

// Dedicated D3D11 video device + IMFDXGIDeviceManager for one HW MFT instance.
struct MfDxgiDevice {
  MfComPtr<ID3D11Device> device;
  MfComPtr<ID3D11DeviceContext> context;
  MfComPtr<IMFDXGIDeviceManager> manager;
  UINT reset_token = 0;

  // `adapter_luid`: the graphics card to open, or nullptr for the system's default one.
  bool Initialize(const LUID* adapter_luid = nullptr);
  void Reset();
};

// Deadlock-free event pump for Asynchronous Windows Hardware MFTs (NVENC / AMF / QuickSync).
class MfAsyncEventQueue final : public IMFAsyncCallback {
 public:
  MfAsyncEventQueue();
  ~MfAsyncEventQueue();

  // Attach to an async MFT's IMFMediaEventGenerator and start listening.
  bool Start(IMFMediaEventGenerator* gen);
  // Stop listening and release the event generator reference.
  void Stop();

  // Wait up to `timeout_ms` until at least one METransformNeedInput arrives (or error/stopped).
  // Returns true if a need-input token was consumed.
  bool ConsumeNeedInput(int timeout_ms);

  // Non-blocking check/consume of METransformHaveOutput.
  bool TryConsumeHaveOutput();

  // Wait up to `timeout_ms` for METransformHaveOutput (or stream change/error/stopped).
  bool WaitForHaveOutput(int timeout_ms);

  // Check and clear pending stream-format-change flag.
  bool TakeStreamChange();

  bool HasError() const;
  HRESULT LastError() const;

  // IUnknown
  STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override;
  STDMETHODIMP_(ULONG) AddRef() override;
  STDMETHODIMP_(ULONG) Release() override;

  // IMFAsyncCallback
  STDMETHODIMP GetParameters(DWORD* flags, DWORD* queue) override;
  STDMETHODIMP Invoke(IMFAsyncResult* result) override;

 private:
  bool ScheduleNext(const MfComPtr<IMFMediaEventGenerator>& gen);

  std::atomic<ULONG> ref_count_{1};
  mutable std::mutex mutex_;
  std::condition_variable cv_;
  MfComPtr<IMFMediaEventGenerator> gen_;
  bool stopped_ = true;
  int need_input_count_ = 0;
  int have_output_count_ = 0;
  bool stream_change_ = false;
  HRESULT last_error_ = S_OK;
};

struct ActivatedMft {
  MfComPtr<IMFActivate> activate;
  MfComPtr<IMFTransform> transform;
  std::string friendly_name;

  void Shutdown();
};

// A hardware MFT the system offers, and the graphics card it belongs to when that is known.
struct HardwareMftCandidate {
  MfComPtr<IMFActivate> activate;
  std::string friendly_name;
  bool has_adapter = false;
  LUID adapter_luid = {};
};

// Hardware MFTs to try in turn: first those of each graphics card (MFTEnum2 filtered by adapter,
// the card that drives the main display first), each with its card so the D3D11 device is opened
// on the same one, then what MFTEnumEx lists without saying whose it is.
std::vector<HardwareMftCandidate> ListHardwareMfts(
    const GUID& category,
    const MFT_REGISTER_TYPE_INFO* input_type,
    const MFT_REGISTER_TYPE_INFO* output_type);

// Why the last hardware encoder was given up, kept for the application's diagnostics.
void SetLastMfEncoderFailure(const std::string& name,
                             const char* stage,
                             HRESULT hr);

// Enumerate hardware MFTs (MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER),
// skipping Microsoft software MFTs, and activate the first working one.
bool ActivateHardwareMft(const GUID& category,
                         const MFT_REGISTER_TYPE_INFO* input_type,
                         const MFT_REGISTER_TYPE_INFO* output_type,
                         ActivatedMft* out);

// Returns true if at least one genuine hardware MFT activates cleanly for the requested types.
bool ProbeHardwareMft(const GUID& category,
                      const MFT_REGISTER_TYPE_INFO* input_type,
                      const MFT_REGISTER_TYPE_INFO* output_type,
                      std::string* friendly_name_out);

// Activates a hardware-accelerated H.264 decoder: first tries dedicated IHV hardware MFTs,
// then activates Windows' inbox CLSID_CMSH264DecoderMFT strictly when D3D11 DXVA2 binds
// cleanly (rejecting CPU-only VMs/RDP so they fall back to WebRTC's software decoder).
bool ActivateHardwareH264Decoder(ActivatedMft* out, MfDxgiDevice* dxgi_out);

// Activates Windows' inbox synchronous CPU H.264 decoder (CLSID_CMSH264DecoderMFT without
// D3D11 DXVA2), used as an automatic in-place fallback when a GPU HW decoder stalls (0 frames).
bool ActivateSoftwareH264Decoder(ActivatedMft* out);

// Returns true iff a hardware-accelerated H.264 decoder (IHV or D3D11 DXVA2) activates cleanly.
bool ProbeHardwareH264Decoder(std::string* friendly_name_out);

// Helper to set a UINT32 or BOOL property on ICodecAPI (best-effort).
HRESULT SetCodecApiUint32(ICodecAPI* api, const GUID& guid, uint32_t value);
HRESULT SetCodecApiBool(ICodecAPI* api, const GUID& guid, bool value);

}  // namespace livekit_ffi

#endif  // defined(_WIN32)
