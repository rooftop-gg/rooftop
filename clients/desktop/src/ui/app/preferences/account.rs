//! My account: signed-in devices, agents, deleting it.
use crate::ui::*;

impl RooftopApp {
    pub fn fetch_devices_and_updates(&mut self, _cx: &mut Context<Self>) {
        self.refresh_devices_and_updates();
    }

    pub fn revoke_device(&mut self, id: &str, _cx: &mut Context<Self>) {
        let http = self.http.clone();
        let id = id.to_string();
        let lang = self.store.lang.code().to_string();
        let tx = self.account_tx();
        tokio::spawn(async move {
            let _ = http.revoke_device(&id, &lang).await;
            if let Ok(list) = http.list_devices(&lang).await {
                let _ = tx.send(AsyncResult::DevicesLoaded(list));
            }
        });
    }

    pub fn start_rename_device(&mut self, id: String, cur_label: String, cx: &mut Context<Self>) {
        self.editing_device_id = Some(id);
        self.device_rename_input
            .update(cx, |s, cx| s.emplace(&cur_label, cx));
        self.pending_focus = Some(self.device_rename_input.focus_handle(cx));
        cx.notify();
    }

    pub fn submit_rename_device(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.editing_device_id.take() else {
            return;
        };
        let label = self.device_rename_input.read(cx).as_str().trim().to_string();
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let is_en = self.store.lang == Lang::En;
        let tx = self.account_tx();
        tokio::spawn(async move {
            match http.rename_device(&id, &label, &lang).await {
                Ok(_) => {
                    if let Ok(list) = http.list_devices(&lang).await {
                        let _ = tx.send(AsyncResult::DevicesLoaded(list));
                    }
                    let _ = tx.send(AsyncResult::Toast(
                        if is_en {
                            "Device renamed"
                        } else {
                            "Appareil renommé"
                        }
                        .to_string(),
                    ));
                }
                Err(e) => {
                    let _ = tx.send(AsyncResult::Toast(format!(
                        "{}: {e}",
                        if is_en { "Rename failed" } else { "Renommage impossible" }
                    )));
                }
            }
        });
        cx.notify();
    }

    pub fn check_agent_pair_code(&mut self, cx: &mut Context<Self>) {
        let code = self.pair_code_input.read(cx).as_str().trim().to_string();
        if code.is_empty() {
            return;
        }
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.account_tx();
        tokio::spawn(async move {
            let res = http
                .pair_info(&code, &lang)
                .await
                .map(|(label, scopes)| (code, label, scopes))
                .map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::PairChecked(res));
        });
    }

    pub fn approve_agent_pair(&mut self, deny: bool, cx: &mut Context<Self>) {
        let Some((code, _, mut scopes)) = self.pair_pending.take() else {
            return;
        };
        let allow_servers = self.pair_allow_servers;
        self.pair_allow_servers = false;
        if allow_servers {
            if !scopes.iter().any(|s| s == "servers") {
                scopes.push("servers".to_string());
            }
        } else {
            scopes.retain(|s| s != "servers");
        }
        if !scopes.iter().any(|s| s == "read") {
            scopes.insert(0, "read".to_string());
        }
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.account_tx();
        tokio::spawn(async move {
            let res = http
                .approve_pair(&code, deny, (!deny).then_some(scopes.as_slice()), &lang)
                .await
                .map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::PairApproved(res));
            if let Ok(list) = http.list_devices(&lang).await {
                let _ = tx.send(AsyncResult::DevicesLoaded(list));
            }
        });
        self.pair_code_input.update(cx, |s, cx| s.emplace("", cx));
        cx.notify();
    }

    pub fn revoke_other_devices(&mut self) {
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.account_tx();
        tokio::spawn(async move {
            match http.revoke_other_devices(&lang).await {
                Ok(()) => {
                    let _ = tx.send(AsyncResult::Toast("Autres appareils déconnectés".into()));
                    if let Ok(list) = http.list_devices(&lang).await {
                        let _ = tx.send(AsyncResult::DevicesLoaded(list));
                    }
                }
                Err(e) => {
                    let _ = tx.send(AsyncResult::Toast(format!("Erreur : {e}")));
                }
            }
        });
    }

    pub fn create_agent_key(&mut self) {
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.account_tx();
        let mut scopes: Vec<&'static str> = match self.agent_tier {
            0 => vec!["read"],
            1 => vec!["read", "draft"],
            _ => vec!["read", "draft", "send"],
        };
        if self.agent_allow_servers {
            scopes.push("servers");
        }
        tokio::spawn(async move {
            let res = http
                .create_agent("Rooftop Native Agent", &scopes, &lang)
                .await
                .map(|(_, tok)| tok)
                .map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::AgentCreated(res));
        });
    }

    pub fn delete_my_account(&mut self) {
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.async_tx.clone();
        tokio::spawn(async move {
            let res = http.delete_account(&lang).await.map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::AccountDeleted(res));
        });
    }
}
