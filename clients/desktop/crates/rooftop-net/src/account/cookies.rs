//! The session cookie: kept, renewed, expired, absorbed from a sign-in; the headers of each request.
use super::*;

impl RooftopHttp {
    pub fn current_cookie(&self) -> Option<String> {
        self.cookie_state.lock().header.clone()
    }

    pub fn current_auth_epoch(&self) -> u64 {
        self.cookie_state.lock().auth_epoch
    }

    pub fn current_signout_epoch(&self) -> u64 {
        self.cookie_state.lock().signout_epoch
    }

    /// Returns `Some(latest_cookie)` once whenever an HTTP response rotated or cleared a session cookie.
    pub fn take_updated_cookie(&self) -> Option<Option<String>> {
        if self.cookie_dirty.swap(false, Ordering::Relaxed) {
            Some(self.current_cookie())
        } else {
            None
        }
    }

    pub(super) fn replace_cookie(&self, cookie: Option<String>) -> Option<String> {
        let mut st = self.cookie_state.lock();
        st.cookie_rev = st.cookie_rev.saturating_add(1);
        st.name_revs.clear();
        st.auth_epoch = st.auth_epoch.wrapping_add(1);
        st.signout_epoch = st.signout_epoch.wrapping_add(1);
        let prev = std::mem::replace(&mut st.header, cookie);
        self.cookie_dirty.store(false, Ordering::Relaxed);
        self.pass_cache.lock().clear();
        prev
    }

    pub fn take_cookie_for_signout(&self) -> Option<String> {
        self.replace_cookie(None)
    }

    #[cfg(test)]
    pub fn set_cookie(&self, cookie: Option<String>) {
        let _ = self.replace_cookie(cookie);
    }

    /// Clears a server-rejected session (HTTP 401 from `/account/token` or `signedIn:false` from
    /// `GET /account`) ONLY if neither `auth_epoch` nor `cookie_rev` moved since this request, so
    /// a stale response can never wipe a freshly rotated session or a newer sign-in.
    pub(super) fn clear_invalidated_session(&self, expected_auth: u64, expected_rev: u64) {
        let mut st = self.cookie_state.lock();
        if st.header.is_none() || st.auth_epoch != expected_auth || st.cookie_rev != expected_rev {
            return;
        }
        st.header = None;
        st.cookie_rev = st.cookie_rev.saturating_add(1);
        st.name_revs.clear();
        st.auth_epoch = st.auth_epoch.wrapping_add(1);
        self.cookie_dirty.store(true, Ordering::Relaxed);
        self.pass_cache.lock().clear();
    }

    pub(crate) fn device_header_value() -> String {
        let os = if cfg!(target_os = "macos") {
            "macOS"
        } else if cfg!(target_os = "windows") {
            "Windows"
        } else {
            "Linux"
        };
        serde_json::json!({
            "kind": "desktop",
            "os": os,
            "version": app_version().to_string(),
        })
        .to_string()
    }

    pub(super) fn base_account_headers(&self, lang: &str, cookie: Option<&str>) -> HeaderMap {
        let mut h = HeaderMap::new();
        if let Ok(v) = HeaderValue::from_str(&self.site_url) {
            h.insert(ORIGIN, v);
        }
        if let Ok(v) = HeaderValue::from_str(&Self::device_header_value()) {
            h.insert("x-rooftop-device", v);
        }
        if let Ok(v) = HeaderValue::from_str(lang) {
            h.insert("x-lang", v);
        }
        if let Some(c) = cookie {
            if let Ok(v) = HeaderValue::from_str(c) {
                h.insert(COOKIE, v);
            }
        }
        h
    }

    pub(super) fn account_headers_with_epochs(&self, lang: &str) -> (HeaderMap, u64, u64, u64) {
        let st = self.cookie_state.lock();
        let h = self.base_account_headers(lang, st.header.as_deref());
        (h, st.auth_epoch, st.signout_epoch, st.cookie_rev)
    }

    pub(super) fn account_headers_with_epoch(&self, lang: &str) -> (HeaderMap, u64, u64) {
        let (h, aep, _, rev) = self.account_headers_with_epochs(lang);
        (h, aep, rev)
    }

    /// Returns true if a `Set-Cookie` attribute list specifies `Max-Age <= 0` or (when no `Max-Age`
    /// is present, per RFC 6265 §5.3) an `Expires` date <= `reference_now_secs`.
    /// Prefers the server's HTTP `Date` header so client wall-clock skew cannot expire fresh cookies.
    pub(super) fn set_cookie_is_expired(raw: &str, reference_now_secs: i64) -> bool {
        let mut max_age: Option<i64> = None;
        let mut expires: Option<i64> = None;
        for attr in raw.split(';').skip(1) {
            let trimmed = attr.trim();
            let Some((k, v)) = trimmed.split_once('=') else {
                continue;
            };
            let k = k.trim();
            let v = v.trim();
            if k.eq_ignore_ascii_case("max-age") {
                if let Ok(secs) = v.parse::<i64>() {
                    max_age = Some(secs);
                }
            } else if k.eq_ignore_ascii_case("expires") {
                if let Some(exp_secs) = Self::parse_http_date_unix(v) {
                    expires = Some(exp_secs);
                }
            }
        }
        // RFC 6265 §5.3: Max-Age takes strict precedence over Expires
        if let Some(secs) = max_age {
            return secs <= 0;
        }
        if let Some(exp_secs) = expires {
            return exp_secs <= reference_now_secs;
        }
        false
    }

    /// Parses all 3 RFC 6265 §5.1.1 HTTP-date forms (IMF-fixdate with or without weekday,
    /// RFC 850 with 2-digit year, and ANSI C asctime `"Sun Nov  6 08:49:37 1994"`) into Unix secs.
    pub(super) fn parse_http_date_unix(s: &str) -> Option<i64> {
        let norm = s.replace('-', " ");
        let parts: Vec<&str> = norm.split_whitespace().collect();
        let parse_mon = |m: &str| -> Option<i64> {
            match m.to_ascii_lowercase().as_str() {
                "jan" => Some(1), "feb" => Some(2), "mar" => Some(3), "apr" => Some(4),
                "may" => Some(5), "jun" => Some(6), "jul" => Some(7), "aug" => Some(8),
                "sep" => Some(9), "oct" => Some(10), "nov" => Some(11), "dec" => Some(12),
                _ => None,
            }
        };
        let (day, month, mut year, hms_str): (i64, i64, i64, &str) = if parts.len() >= 5
            && !parts[0].chars().all(|c| c.is_ascii_digit())
            && parse_mon(parts[1]).is_some()
            && parts[3].contains(':')
        {
            // asctime: Sun Nov  6 08:49:37 1994 (parts[0] is non-numeric weekday, not DD)
            (parts[2].parse().ok()?, parse_mon(parts[1])?, parts[4].parse().ok()?, parts[3])
        } else {
            // IMF-fixdate / RFC 850: [DayName,] DD Mon YYYY HH:MM:SS GMT
            let idx = if parts.first().map(|p| p.ends_with(',')).unwrap_or(false) { 1 } else { 0 };
            if parts.len() < idx + 4 {
                return None;
            }
            (
                parts[idx].parse().ok()?,
                parse_mon(parts[idx + 1])?,
                parts[idx + 2].parse().ok()?,
                parts[idx + 3],
            )
        };
        if (0..=69).contains(&year) {
            year += 2000;
        } else if (70..=99).contains(&year) {
            year += 1900;
        } else if year < 1601 {
            return None;
        }
        let is_leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
        let max_day = match month {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 => if is_leap { 29 } else { 28 },
            _ => return None,
        };
        if !(1..=max_day).contains(&day) {
            return None;
        }
        let mut hms = hms_str.split(':');
        let hour: i64 = hms.next()?.parse().ok()?;
        let min: i64 = hms.next()?.parse().ok()?;
        let sec: i64 = hms.next()?.parse().ok()?;
        if hms.next().is_some()
            || !(0..=23).contains(&hour)
            || !(0..=59).contains(&min)
            || !(0..=59).contains(&sec)
        {
            return None;
        }
        // Howard Hinnant's civil-from-days inverse (exact Gregorian days since 1970-01-01)
        let y = year - if month <= 2 { 1 } else { 0 };
        let era = y.div_euclid(400);
        let yoe = y.rem_euclid(400);
        let doy = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        let days = era * 146097 + doe - 719468;
        Some(days * 86400 + hour * 3600 + min * 60 + sec)
    }

    /// Coalesces `Set-Cookie` headers in one response (RFC 6265: last header per name wins).
    /// Compares `Expires` against the response's `Date` header when present (immune to client clock skew).
    pub(super) fn coalesce_set_cookies(headers: &HeaderMap) -> HashMap<String, Option<String>> {
        let ref_now = headers
            .get(DATE)
            .and_then(|v| v.to_str().ok())
            .and_then(Self::parse_http_date_unix)
            .unwrap_or_else(|| {
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0)
            });
        let mut ops: HashMap<String, Option<String>> = HashMap::new();
        for val in headers.get_all(SET_COOKIE) {
            if let Ok(s) = val.to_str() {
                let clears = Self::set_cookie_is_expired(s, ref_now);
                if let Some(pair) = s.split(';').next() {
                    if let Some((k, v)) = pair.trim().split_once('=') {
                        let k = k.trim().to_string();
                        let v = v.trim().to_string();
                        if k.is_empty() {
                            continue;
                        }
                        if clears || v.is_empty() {
                            ops.insert(k, None);
                        } else {
                            ops.insert(k, Some(v));
                        }
                    }
                }
            }
        }
        ops
    }

    pub(super) fn apply_cookie_ops(st: &mut CookieState, ops: HashMap<String, Option<String>>) -> Vec<String> {
        let mut jar: HashMap<String, String> = HashMap::new();
        if let Some(existing) = st.header.as_deref() {
            for part in existing.split(';') {
                if let Some((k, v)) = part.trim().split_once('=') {
                    jar.insert(k.trim().to_string(), v.trim().to_string());
                }
            }
        }
        let mut changed_keys = Vec::new();
        for (k, val_opt) in ops {
            match val_opt {
                None => {
                    if jar.remove(&k).is_some() {
                        changed_keys.push(k);
                    }
                }
                Some(v) => {
                    if jar.get(&k).map(|cur| cur != &v).unwrap_or(true) {
                        jar.insert(k.clone(), v);
                        changed_keys.push(k);
                    }
                }
            }
        }
        if !changed_keys.is_empty() {
            let mut entries: Vec<(String, String)> = jar.into_iter().collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            let joined = entries
                .into_iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("; ");
            st.header = if joined.is_empty() { None } else { Some(joined) };
        }
        changed_keys
    }

    /// Atomically merges `Set-Cookie` headers into the cookie jar under a single lock.
    /// - Returns `None` if `auth_epoch` moved (logout/sign-in) so callers reject stale responses.
    /// - Filters per cookie name against `name_revs`: ops for cookie names already mutated after
    ///   `req_rev` are dropped as stale, while ops for untouched names (e.g. a rotated session
    ///   token racing a sibling `locale` update) are still applied.
    /// - Returns `Some((st.auth_epoch, expected_rev))` where `expected_rev` stays `req_rev` if a
    ///   concurrent sibling already moved `cookie_rev`, so a stale 401/signedIn:false cannot wipe
    ///   a freshly rotated session.
    pub(super) fn absorb_cookies(&self, headers: &HeaderMap, req_epoch: u64, req_rev: u64) -> Option<(u64, u64)> {
        let mut ops = Self::coalesce_set_cookies(headers);
        let mut st = self.cookie_state.lock();
        if st.auth_epoch != req_epoch {
            return None;
        }
        let concurrent_change = st.cookie_rev != req_rev;
        if concurrent_change {
            ops.retain(|k, _| st.name_revs.get(k).copied().unwrap_or(0) <= req_rev);
        }
        let had_cookie = st.header.is_some();
        if !ops.is_empty() {
            let changed_keys = Self::apply_cookie_ops(&mut st, ops);
            if !changed_keys.is_empty() {
                st.cookie_rev = st.cookie_rev.saturating_add(1);
                let new_rev = st.cookie_rev;
                for k in changed_keys {
                    st.name_revs.insert(k, new_rev);
                }
                self.cookie_dirty.store(true, Ordering::Relaxed);
                self.pass_cache.lock().clear();
            }
        }
        if had_cookie && st.header.is_none() {
            st.auth_epoch = st.auth_epoch.wrapping_add(1);
            st.name_revs.clear();
            self.pass_cache.lock().clear();
        }
        let expected_rev = if concurrent_change { req_rev } else { st.cookie_rev };
        Some((st.auth_epoch, expected_rev))
    }

    /// Installs validated sign-in cookie ops. Guarded by `signout_epoch` (not `auth_epoch`) so a
    /// background request clearing an expired cookie cannot cancel an in-flight sign-in, while
    /// explicit `sign_out()` cancels it immediately and returns the orphan cookie for revocation.
    /// When `ops` contains only clearing ops (`None`), still applies those deletions before
    /// returning `MissingCookie` so expired cookies the server cleared are not retained.
    pub(super) fn absorb_signin_ops(
        &self,
        ops: HashMap<String, Option<String>>,
        req_signout_epoch: u64,
    ) -> std::result::Result<(), SignInAbsorbErr> {
        let mut st = self.cookie_state.lock();
        if st.signout_epoch != req_signout_epoch {
            let mut tmp = CookieState {
                header: None,
                cookie_rev: 0,
                name_revs: HashMap::new(),
                auth_epoch: 0,
                signout_epoch: 0,
            };
            Self::apply_cookie_ops(&mut tmp, ops);
            return Err(SignInAbsorbErr::Cancelled(tmp.header));
        }
        if !ops.values().any(|v| v.is_some()) {
            let had_cookie = st.header.is_some();
            if !ops.is_empty() {
                let changed_keys = Self::apply_cookie_ops(&mut st, ops);
                if !changed_keys.is_empty() {
                    st.cookie_rev = st.cookie_rev.saturating_add(1);
                    let new_rev = st.cookie_rev;
                    for k in changed_keys {
                        st.name_revs.insert(k, new_rev);
                    }
                    self.cookie_dirty.store(true, Ordering::Relaxed);
                    self.pass_cache.lock().clear();
                    if had_cookie && st.header.is_none() {
                        st.auth_epoch = st.auth_epoch.wrapping_add(1);
                        st.name_revs.clear();
                    }
                }
            }
            return Err(SignInAbsorbErr::MissingCookie);
        }
        // Start from a clean jar so cookies from any previous account never bleed into the new session.
        let mut fresh = CookieState {
            header: None,
            cookie_rev: 0,
            name_revs: HashMap::new(),
            auth_epoch: 0,
            signout_epoch: 0,
        };
        Self::apply_cookie_ops(&mut fresh, ops);
        if st.header != fresh.header {
            st.header = fresh.header;
            st.cookie_rev = st.cookie_rev.saturating_add(1);
            self.cookie_dirty.store(true, Ordering::Relaxed);
        }
        st.name_revs.clear();
        st.auth_epoch = st.auth_epoch.wrapping_add(1);
        self.pass_cache.lock().clear();
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn absorb_signin_cookies(
        &self,
        headers: &HeaderMap,
        req_signout_epoch: u64,
    ) -> std::result::Result<(), SignInAbsorbErr> {
        self.absorb_signin_ops(Self::coalesce_set_cookies(headers), req_signout_epoch)
    }
}
