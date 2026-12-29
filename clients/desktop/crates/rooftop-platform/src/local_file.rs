//! A decrypted video, lent to the player from memory: ffmpeg, WebView2 and WKWebView all read an address, and a
//! private file must not be written to the disk for that. It answers on this computer only, at an address nobody can
//! guess, and stops answering as soon as it is dropped. Nothing is left behind, a crash included.

use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, Shutdown, TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

pub struct LocalFile {
    pub url: String,
    pub bytes: Arc<Vec<u8>>,
    port: u16,
    stop: Arc<AtomicBool>,
}

impl LocalFile {
    /// Lends `bytes` under `secret`, a word drawn at random by the caller.
    pub fn lend(bytes: Arc<Vec<u8>>, mime: &str, secret: &str) -> std::io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        let path = format!("/{secret}");
        let url = format!("http://127.0.0.1:{port}{path}");
        // Only a video is played from here: any other type would let a page in.
        let mime = if mime.starts_with("video/") && mime.bytes().all(|b| b.is_ascii_graphic()) { mime } else { "video/mp4" };
        let (mime, stop, lent) = (mime.to_string(), Arc::new(AtomicBool::new(false)), Arc::clone(&bytes));
        let stopped = Arc::clone(&stop);
        std::thread::Builder::new().name("rooftop-lent-video".into()).spawn(move || {
            for stream in listener.incoming() {
                if stopped.load(Ordering::SeqCst) {
                    return;
                }
                let Ok(stream) = stream else { continue };
                let (path, mime, lent, stopped) = (path.clone(), mime.clone(), Arc::clone(&lent), Arc::clone(&stopped));
                let _ = std::thread::Builder::new()
                    .name("rooftop-lent-video-read".into())
                    .spawn(move || answer(stream, &path, &mime, &lent, &stopped));
            }
        })?;
        Ok(Self { url, bytes, port, stop })
    }
}

impl Drop for LocalFile {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wakes the thread that waits for the next reader, so that it sees the end.
        let _ = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, self.port).into(), Duration::from_millis(200));
    }
}

/// First and last byte asked by a `Range` header, within a file of `len` bytes; `Err` when it lies outside.
fn asked_range(header: Option<&str>, len: usize) -> Result<Option<(usize, usize)>, ()> {
    let Some(spec) = header.and_then(|h| h.trim().strip_prefix("bytes=")) else { return Ok(None) };
    let (from, to) = spec.split(',').next().unwrap_or("").trim().split_once('-').ok_or(())?;
    let last = len.checked_sub(1).ok_or(())?;
    let (first, end) = if from.is_empty() {
        let tail: usize = to.parse().map_err(|_| ())?;
        (len.saturating_sub(tail.max(1)), last)
    } else {
        let first: usize = from.parse().map_err(|_| ())?;
        (first, if to.is_empty() { last } else { to.parse::<usize>().map_err(|_| ())?.min(last) })
    };
    if first > end { Err(()) } else { Ok(Some((first, end))) }
}

fn answer(mut stream: TcpStream, path: &str, mime: &str, bytes: &[u8], stop: &AtomicBool) -> Option<()> {
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok()?;
    stream.set_write_timeout(Some(Duration::from_millis(500))).ok()?;
    let mut lines = BufReader::new(stream.try_clone().ok()?.take(16 * 1024)).lines();
    let first = lines.next()?.ok()?;
    let mut range = None;
    for line in lines {
        let line = line.ok()?;
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("range")
        {
            range = Some(value.trim().to_string());
        }
    }
    let mut words = first.split(' ');
    let (method, asked) = (words.next()?, words.next()?);
    if asked != path || !matches!(method, "GET" | "HEAD") {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return None;
    }
    let len = bytes.len();
    let (status, from, to) = match asked_range(range.as_deref(), len) {
        Ok(None) => ("200 OK".to_string(), 0, len),
        Ok(Some((a, b))) => (format!("206 Partial Content\r\nContent-Range: bytes {a}-{b}/{len}"), a, b + 1),
        Err(()) => (format!("416 Range Not Satisfiable\r\nContent-Range: bytes */{len}"), 0, 0),
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        to - from
    );
    stream.write_all(head.as_bytes()).ok()?;
    if method == "GET" {
        let mut left = &bytes[from..to];
        // A paused player stops reading for as long as it likes: each wait is short, to see the end when it comes.
        while !left.is_empty() && !stop.load(Ordering::SeqCst) {
            match stream.write(&left[..left.len().min(64 * 1024)]) {
                Ok(0) => break,
                Ok(n) => left = &left[n..],
                Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut | std::io::ErrorKind::Interrupted) => {}
                Err(_) => break,
            }
        }
    }
    let _ = stream.shutdown(Shutdown::Write);
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(port: u16, path: &str, range: Option<&str>) -> (String, Vec<u8>) {
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).expect("someone answers");
        let range = range.map(|r| format!("Range: {r}\r\n")).unwrap_or_default();
        write!(s, "GET {path} HTTP/1.1\r\nHost: x\r\n{range}\r\n").unwrap();
        let mut all = Vec::new();
        s.read_to_end(&mut all).unwrap();
        let cut = all.windows(4).position(|w| w == b"\r\n\r\n").expect("a head") + 4;
        (String::from_utf8_lossy(&all[..cut]).into_owned(), all[cut..].to_vec())
    }

    #[test]
    fn net_loopback_a_lent_video_is_read_whole_or_in_part_and_only_at_its_address() {
        let bytes: Vec<u8> = (0..200_000u32).map(|n| n as u8).collect();
        let lent = LocalFile::lend(Arc::new(bytes.clone()), "video/webm", "secret").unwrap();
        assert!(crate::inline_video::is_safe_video_url(&lent.url));
        let (head, body) = get(lent.port, "/secret", None);
        assert!(head.starts_with("HTTP/1.1 200") && head.contains("video/webm") && head.contains("no-store"));
        assert_eq!(body, bytes);
        let (head, body) = get(lent.port, "/secret", Some("bytes=10-19"));
        assert!(head.contains("206") && head.contains("bytes 10-19/200000"));
        assert_eq!(body, &bytes[10..20]);
        assert_eq!(get(lent.port, "/secret", Some("bytes=-5")).1, &bytes[199_995..]);
        assert!(get(lent.port, "/secret", Some("bytes=200000-")).0.contains("416"));
        assert!(get(lent.port, "/other", None).0.contains("404"));
    }

    #[test]
    fn net_loopback_a_page_is_never_lent_as_a_page() {
        let lent = LocalFile::lend(Arc::new(b"<script>".to_vec()), "text/html", "s").unwrap();
        assert!(get(lent.port, "/s", None).0.contains("Content-Type: video/mp4"));
    }

    #[test]
    fn net_loopback_nobody_answers_once_it_is_closed() {
        let lent = LocalFile::lend(Arc::new(vec![1; 10]), "video/mp4", "s").unwrap();
        let (port, kept) = (lent.port, Arc::downgrade(&lent.bytes));
        drop(lent);
        for _ in 0..100 {
            if kept.upgrade().is_none() && TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err() {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("the decrypted video is still in memory, or still answered");
    }
}
