use std::time::Instant;

#[derive(Debug, Clone, Copy, Default)]
pub struct ProcessMetrics {
    pub rss_mb: f64,
    pub cpu_percent: f64,
}

pub struct MetricsSampler {
    last_wall: Instant,
    last_cpu_secs: f64,
}

impl MetricsSampler {
    pub fn new() -> Self {
        let now = Instant::now();
        Self {
            last_wall: now,
            last_cpu_secs: read_process_cpu_secs().unwrap_or(0.0),
        }
    }

    pub fn sample(&mut self) -> ProcessMetrics {
        let now = Instant::now();
        let dt = now.duration_since(self.last_wall).as_secs_f64();
        let cpu_now = read_process_cpu_secs().unwrap_or(self.last_cpu_secs);
        let cpu_percent = if dt >= 0.05 {
            let pct = ((cpu_now - self.last_cpu_secs).max(0.0) / dt) * 100.0;
            self.last_wall = now;
            self.last_cpu_secs = cpu_now;
            pct
        } else {
            0.0
        };

        ProcessMetrics {
            rss_mb: read_rss_mb().unwrap_or(0.0),
            cpu_percent,
        }
    }
}

#[cfg(target_os = "linux")]
pub fn read_rss_mb() -> Option<f64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            let kb: f64 = rest.split_whitespace().next()?.parse().ok()?;
            return Some(kb / 1024.0);
        }
    }
    None
}

#[cfg(not(target_os = "linux"))]
pub fn read_rss_mb() -> Option<f64> {
    None
}

#[cfg(target_os = "linux")]
fn read_process_cpu_secs() -> Option<f64> {
    let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
    let rparen = stat.rfind(')')?;
    let fields: Vec<&str> = stat[rparen + 2..].split_whitespace().collect();
    // utime is field 14 (index 11 after ')'), stime is field 15 (index 12 after ')')
    let utime: u64 = fields.get(11)?.parse().ok()?;
    let stime: u64 = fields.get(12)?.parse().ok()?;
    let ticks = unsafe { libc_sysconf_clk_tck() } as f64;
    if ticks <= 0.0 {
        return None;
    }
    Some((utime + stime) as f64 / ticks)
}

#[cfg(target_os = "linux")]
unsafe fn libc_sysconf_clk_tck() -> i64 {
    // Linux x86_64/arm64 USER_HZ is universally 100 Hz; avoid needing direct libc crate dependency.
    100
}

#[cfg(not(target_os = "linux"))]
fn read_process_cpu_secs() -> Option<f64> {
    None
}
