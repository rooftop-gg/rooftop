//! What comes back from work done away from the window, to be applied in it.
use super::*;

/// Where work done for the account signed in now sends its result. Once that account signs out, the result is
/// dropped: nothing of one account is applied, let alone sent, under the next.
#[derive(Clone)]
pub(super) struct AccountTx {
    tx: mpsc::UnboundedSender<AsyncResult>,
    now: Arc<AtomicU64>,
    account_gen: u64,
}

impl AccountTx {
    pub(super) fn send(&self, res: AsyncResult) -> bool {
        self.tx.send(AsyncResult::OfAccount { account_gen: self.account_gen, res: Box::new(res) }).is_ok()
    }

    /// Asked before work away from the window speaks for the account by itself.
    pub(super) fn still_signed_in(&self) -> bool {
        self.now.load(Ordering::Relaxed) == self.account_gen
    }
}

impl RooftopApp {
    pub(super) fn account_tx(&self) -> AccountTx {
        AccountTx { tx: self.async_tx.clone(), now: self.account_gen.clone(), account_gen: self.account_gen.load(Ordering::Relaxed) }
    }
}

pub enum AsyncResult {
    /// The result of work done for an account (`AccountTx`).
    OfAccount {
        account_gen: u64,
        res: Box<AsyncResult>,
    },
    AccountLoaded(AccountInfo),
    OtpSent {
        signout_epoch: u64,
        res: Result<u64, String>,
    },
    OtpVerified {
        signout_epoch: u64,
        res: Result<AccountInfo, String>,
    },
    PseudoSaved {
        signout_epoch: u64,
        res: Result<AccountInfo, String>,
    },
    AccountHandleSaved {
        requested: String,
        old_handle: String,
        signout_epoch: u64,
        res: Result<AccountInfo, String>,
    },
    DevicesLoaded(Vec<DeviceEntry>),
    /// A space disk cache loaded off the UI thread (for active switch fallback or background prewarm).
    SpaceDiskCacheLoaded {
        url: String,
        conn_id: u64,
        snap: Box<CachedSpace>,
    },
    /// A file is up and `msg` puts it to use, on the server it went to and no other.
    ServerFileReady {
        server_base: String,
        msg: Box<ClientMessage>,
        done: String,
    },
    RoomBannerUploaded {
        server_base: String,
        channel_id: String,
        file_id: String,
    },
    WebhookAvatarUploaded {
        server_base: String,
        channel_id: String,
        hook_id: String,
        file_id: String,
    },
    ServerBannerUploaded {
        server_base: String,
        file_id: String,
    },
    UpdateManifestChecked {
        kind: UpdateCheckKind,
        seq: u64,
        res: Result<UpdateManifest, String>,
    },
    UpdateProgress {
        version: String,
        percent: u8,
    },
    UpdateReady {
        version: String,
        artifact_path: std::path::PathBuf,
    },
    UpdateFailed {
        err: String,
        /// The announced file is no longer on the storage.
        gone: bool,
    },
    ReleaseNotesLoaded(Result<Vec<updater::RemoteReleaseNote>, String>),
    PairChecked(Result<(String, String, Vec<String>), String>),
    PairApproved(Result<(), String>),
    GifsLoaded {
        req_seq: u64,
        query: String,
        lang: String,
        list: Vec<Gif>,
    },
    GifsFailed {
        req_seq: u64,
    },
    LinkPreviewLoaded {
        url: String,
        preview: Option<LinkPreview>,
    },
    InviteServerInfoLoaded {
        key: String,
        info: Option<ServerInfo>,
    },
    StreamPreviewLoaded {
        key: String,
        request: u64,
        image: Option<Arc<RenderImage>>,
    },
    AgentCreated(Result<String, String>),
    /// What the server asks someone who deletes their account.
    GoodbyeRead(Option<crate::account::Goodbye>),
    AccountDeleted { answered: bool, res: Result<(), String> },
    /// Files picked in the system's window: they are being read (`FilesAdding`).
    FilesPicked { target_key: String, ticket: u64 },
    FilesStaged {
        target_key: String,
        ticket: u64,
        batch: StagedBatch,
    },
    /// A file on its way, or what the disk kept (`app/chat/outbox.rs`).
    Outbox(OutboxNews),
    EncryptedAttachmentOpened {
        e2ee_gen: u64,
        path: Option<std::path::PathBuf>,
        saved_only: bool,
        error: Option<String>,
    },
    AvatarUploaded {
        /// The choice it answers, see `avatar_pick`.
        pick: u64,
        fid: String,
        profile_id: String,
        /// The server it went to, `None` for the account.
        server_base: Option<String>,
    },
    /// My account's `photo` sent to the self-hosted server at `base`: the `file` it became there, `None` when it failed.
    PhotoCarried {
        base: String,
        photo: String,
        file: Option<String>,
    },
    ServerIconUploaded {
        upload_gen: u64,
        base: String,
        fid: String,
    },
    ServerIconUploadFailed {
        upload_gen: u64,
        msg: String,
    },
    SoundUploaded {
        file: String,
        name: String,
    },
    AvatarCropLoaded {
        target: AvatarCropTarget,
        res: Result<crate::assets::AvatarCropPreview, String>,
    },
    AvatarCropFailed(String),
    ClipSaved {
        account_gen: u64,
        clip: Option<crate::store::SavedClip>,
        is_instant: bool,
    },
    StreamerAppDetected(bool),
    RemoteImageReady { remeasure_chat: bool },
    AudioClipLoaded {
        url: String,
        load_gen: u64,
        result: Result<crate::sounds::DecodedClip, String>,
    },
    DesktopNotifTested(Result<(), String>),
    CatchupLoaded {
        epoch: u64,
        requested_server: Option<String>,
        fallback_slug: Option<String>,
        res: Result<(HomeCatchupResponse, bool), String>,
    },
    FeedbackOpenCaptured {
        session: u64,
        res: Result<(String, Arc<RenderImage>), String>,
    },
    FeedbackShotCaptured {
        session: u64,
        res: Result<(String, Arc<RenderImage>), String>,
    },
    FeedbackImagesLoaded {
        session: u64,
        loaded: Vec<(String, Arc<RenderImage>)>,
        failed: usize,
    },
    FeedbackVideoLoaded {
        session: u64,
        res: Result<(String, String, u64), String>,
    },
    Toast(String),
    /// A space made: its address, or why not.
    SpaceCreated {
        signout_epoch: u64,
        req_gen: u64,
        from_onboarding: bool,
        quick_voice: bool,
        name: String,
        res: Result<String, String>,
    },
    /// The public servers, or none when they could not be read.
    DirectoryLoaded { asked: u64, searched: bool, places: Option<Vec<rooftop_net::account::PublicPlace>> },
    /// Probe result for a user-entered self-hosted Rooftop server URL.
    SelfHostChecked {
        signout_epoch: u64,
        req_gen: u64,
        base: String,
        invite: Option<String>,
        admin: Option<String>,
        probe: Option<crate::account::SelfHostProbe>,
    },
    /// Result of sending a 6-digit login code to a self-hosted server's own `/account` service.
    SelfHostOtpSent {
        signout_epoch: u64,
        req_gen: u64,
        res: Result<u64, String>,
    },
    /// Result of authenticating against a self-hosted server's own `/account` service.
    SelfHostAuthed {
        signout_epoch: u64,
        req_gen: u64,
        res: Result<rooftop_net::account::SelfHostAuthOutcome, String>,
    },
    /// Loaded `/api/server/hosting` snapshot for the active standalone self-hosted server.
    HostingLoaded {
        server_base: String,
        req_gen: u64,
        res: Result<rooftop_core::protocol::HostingSnapshot, String>,
    },
    /// Completed an owner mutation against `/api/server/hosting/*`.
    HostingActionDone {
        server_base: String,
        req_gen: u64,
        notice_ok: String,
        reload: bool,
        res: Result<(), String>,
    },
    /// A space left (its name in its address), or why not.
    SpaceLeft { slug: String, auth_epoch: u64, res: Result<(), String> },
    ViewerLoaded {
        load_gen: u64,
        res: Result<crate::ui::app::chat::viewer::ViewerFile, ViewFail>,
    },
    ViewerSaved {
        key: String,
        kind: ViewKind,
        res: Result<std::path::PathBuf, ()>,
    },
    PdfPageRendered {
        req_gen: u64,
        page: usize,
        img: Option<Arc<RenderImage>>,
    },
    /// It arrived: the pictures can go.
    FeedbackSent(FeedbackLeaving),
    /// Feedback delivery failed even after retries: show localized error and restore unsent draft text.
    FeedbackFailed {
        id: String,
        text: String,
        leaving: FeedbackLeaving,
        title: String,
        subtitle: String,
    },
    /// What the connected front server offers: `/api/translate`, `/api/gifs`.
    FrontServices { translate: bool, gifs: bool },
    /// Bounded fallback to connect Hub if Home welcome hasn't arrived yet on cold launch.
    HubBootFallback(u64),
    /// Chat message translation finished.
    MessageTranslated {
        key: String,
        source_text: String,
        target: String,
        manual: bool,
        is_e2ee: bool,
        res: Result<crate::account::TranslateReply, String>,
    },
    /// All is ready to translate the composer's draft: whether its words may leave is looked at now.
    DraftReady {
        seq: u64,
        scope: String,
        server_base: String,
        source_text: String,
        target: String,
        pass: Result<Option<String>, String>,
    },
    /// Outgoing composer draft translation finished.
    DraftTranslated {
        seq: u64,
        scope: String,
        source_text: String,
        res: Result<crate::account::TranslateReply, String>,
    },
    ClipFrames {
        nonce: u64,
        frames: Vec<(u64, Arc<RenderImage>)>,
    },
    ClipSavedHere {
        nonce: u64,
        part: (u64, u64),
        clip: Option<Box<crate::store::SavedClip>>,
    },
    ClipReadyToSend {
        nonce: u64,
        target: crate::ui::ClipChatTarget,
        title: String,
        caption: String,
        res: Result<crate::video::CutClip, crate::video::CutError>,
    },
}

pub enum OutboxNews {
    Moves { nonce: String, key: String, percent: u8 },
    Up { nonce: String, key: String, up: crate::outbox::Up },
    Failed { nonce: String, key: String, began: Instant, error: String },
    /// A file's picture, large enough for its line.
    Thumb { nonce: String, key: String, thumb: Arc<RenderImage> },
    Kept { owner: String, items: Vec<crate::outbox::Pending> },
}
