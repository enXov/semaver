use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use steam_depot_downloader_mod::{DepotDownloader, DownloadReport, DownloadRequest, ProgressEvent};
use tokio::sync::{mpsc, Notify};

#[derive(Clone)]
pub struct CancelSignal {
    trigger: Arc<dyn Fn() + Send + Sync>,
}

impl CancelSignal {
    #[must_use]
    pub fn from_fn(trigger: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self { trigger }
    }

    pub fn cancel(&self) {
        (self.trigger)();
    }
}

#[derive(Clone, Default)]
pub struct MockCancellation {
    inner: Arc<MockCancellationInner>,
}

#[derive(Default)]
struct MockCancellationInner {
    cancelled: AtomicBool,
    notify: Notify,
}

impl MockCancellation {
    pub fn cancel(&self) {
        self.inner.cancelled.store(true, Ordering::SeqCst);
        self.inner.notify.notify_waiters();
    }

    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        self.inner.cancelled.load(Ordering::SeqCst)
    }

    pub async fn cancelled(&self) {
        loop {
            let notified = self.inner.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

pub struct BackendRun {
    pub events: mpsc::Receiver<ProgressEvent>,
    pub cancel: CancelSignal,
    pub join: Pin<Box<dyn Future<Output = steam_depot_downloader_mod::Result<DownloadReport>> + Send>>,
}

pub trait DepotBackend: Send + Sync + 'static {
    fn start(&self, request: DownloadRequest) -> BackendRun;
}

pub struct RealDepotBackend {
    downloader: DepotDownloader,
}

impl RealDepotBackend {
    pub fn new() -> steam_depot_downloader_mod::Result<Self> {
        Ok(Self {
            downloader: DepotDownloader::new()?,
        })
    }
}

impl DepotBackend for RealDepotBackend {
    fn start(&self, request: DownloadRequest) -> BackendRun {
        let mut handle = self.downloader.download(request);
        let events = handle
            .take_events()
            .expect("fresh DownloadHandle always provides event stream");
        let token = handle.cancellation_token();
        let cancel = CancelSignal::from_fn(Arc::new(move || token.cancel()));
        let join = Box::pin(async move {
            // Move `handle` into the `join` future so `DownloadHandle::drop` does not cancel
            // the in-flight download prematurely before completion.
            handle.join().await
        });

        BackendRun {
            events,
            cancel,
            join,
        }
    }
}

pub type MockScript = Box<
    dyn FnOnce(
            DownloadRequest,
            mpsc::Sender<ProgressEvent>,
            MockCancellation,
        )
            -> Pin<Box<dyn Future<Output = steam_depot_downloader_mod::Result<DownloadReport>> + Send>>
        + Send,
>;

#[derive(Default)]
pub struct MockDepotBackend {
    scripts: Arc<Mutex<VecDeque<MockScript>>>,
    started_requests: Arc<Mutex<Vec<DownloadRequest>>>,
}

impl MockDepotBackend {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push_script<F, Fut>(&self, script: F)
    where
        F: FnOnce(DownloadRequest, mpsc::Sender<ProgressEvent>, MockCancellation) -> Fut
            + Send
            + 'static,
        Fut: Future<Output = steam_depot_downloader_mod::Result<DownloadReport>> + Send + 'static,
    {
        let boxed: MockScript = Box::new(move |req, tx, cancel| Box::pin(script(req, tx, cancel)));
        self.scripts
            .lock()
            .expect("mock scripts lock poisoned")
            .push_back(boxed);
    }

    #[must_use]
    pub fn started_count(&self) -> usize {
        self.started_requests
            .lock()
            .expect("mock requests lock poisoned")
            .len()
    }
}

impl DepotBackend for MockDepotBackend {
    fn start(&self, request: DownloadRequest) -> BackendRun {
        self.started_requests
            .lock()
            .expect("mock requests lock poisoned")
            .push(request.clone());

        let script = self
            .scripts
            .lock()
            .expect("mock scripts lock poisoned")
            .pop_front()
            .expect("MockDepotBackend had no queued script for start()");

        let (tx, rx) = mpsc::channel(256);
        let mock_cancel = MockCancellation::default();
        let mock_cancel_for_script = mock_cancel.clone();
        let cancel = CancelSignal::from_fn(Arc::new(move || mock_cancel.cancel()));

        let join = Box::pin(async move {
            let fut = script(request, tx, mock_cancel_for_script);
            fut.await
        });

        BackendRun {
            events: rx,
            cancel,
            join,
        }
    }
}
