import type { AdminExtensionUI } from '../extension'
import { ico } from './icons'

const escHtml = (raw: string): string =>
  raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** Instance admin tabs & panels (optional extension slots injected only when mounted). */
export const tabs = (ext?: AdminExtensionUI): string => `<div class="shell" id="shell">
  <header class="bar"><button class="btn btn-icon" type="button" id="menu-open" aria-label="Ouvrir le menu" data-ta="Open menu">${ico('more')}</button><img class="brand-logo" src="/admin/favicon.svg" alt=""><strong id="bar-title" data-t="Dashboard">Dashboard</strong></header>
  <aside class="rail">
    <div class="brand">
      <img class="brand-logo" src="/admin/favicon.svg" alt=""><span class="brand-name">Rooftop</span><span class="badge-app">${escHtml(ext?.brandLabel || 'Admin')}</span>
      <button class="btn btn-icon" type="button" id="menu-fold" aria-label="Replier le menu" data-ta="Collapse menu">${ico('panel-left-close')}</button>
    </div>
    <div class="nav-links">
      <button class="nav-btn" data-tab="home">${ico('layout-dashboard')}<span data-t="Dashboard">Dashboard</span></button>
${ext?.navHtml ?? ''}
      <button class="nav-btn" data-group="moderation">${ico('shield')}<span data-t="Moderation">Modération</span><b class="nav-count" id="nav-reports"></b></button>
      <button class="nav-btn" data-group="metrics">${ico('bar-chart')}<span data-t="Metrics">Mesures</span></button>
      <button class="nav-btn" data-group="infrastructure">${ico('server')}<span data-t="Infrastructure">Infrastructure</span><b class="nav-count soft" id="nav-infra"></b></button>
      <button class="nav-btn" data-group="team">${ico('users')}<span data-t="Team">Équipe</span><b class="nav-count soft" id="nav-people"></b></button>
    </div>
    <div class="rail-foot">
      <div class="here-now" id="here-now" role="status"></div>
      <div class="rail-foot-row">
        <div class="user-cell" id="me-slot"></div>
        <div class="dd dd-lang" id="admin-lang"></div>
        <a class="back" id="admin-back-link" href="/app/" title="Retour à Rooftop" data-tt="Back to Rooftop" aria-label="Retour à Rooftop" data-ta="Back to Rooftop">${ico('arrow-left')}</a>
      </div>
    </div>
  </aside>
  <main class="main">
    <nav class="subtabs" id="subtabs" hidden>
      <div class="chips" data-sub-group="moderation" role="tablist" aria-label="Modération" data-ta="Moderation" hidden>
        <button type="button" class="chip" role="tab" data-tab="users">${ico('users')}<span data-t="Users">Utilisateurs</span></button>
        <button type="button" class="chip" role="tab" data-tab="reports" data-needs="content.moderate users.shadowban users.ban" style="display:none">${ico('flag')}<span data-t="Reports">Signalements</span><b class="sub-count" id="sub-reports"></b></button>
        <button type="button" class="chip" role="tab" data-tab="isolations">${ico('link')}<span data-t="Linked accounts">Comptes liés</span></button>
${ext?.subtabsHtml?.moderation ?? ''}
      </div>
      <div class="chips" data-sub-group="metrics" role="tablist" aria-label="Mesures" data-ta="Metrics" hidden>
${ext?.subtabsHtml?.metrics ?? ''}
        <button type="button" class="chip" role="tab" data-tab="live">${ico('volume-2')}<span data-t="Live">En direct</span></button>
      </div>
      <div class="chips" data-sub-group="infrastructure" role="tablist" aria-label="Infrastructure" data-ta="Infrastructure" hidden>
        <button type="button" class="chip" role="tab" data-tab="nodes">${ico('server')}<span data-t="Nodes">Nœuds</span></button>
        <button type="button" class="chip" role="tab" data-tab="audio">${ico('headphones')}<span data-t="Audio">Audio</span></button>
${ext?.subtabsHtml?.infrastructure ?? ''}
      </div>
      <div class="chips" data-sub-group="team" role="tablist" aria-label="Équipe" data-ta="Team" hidden>
        <button type="button" class="chip" role="tab" data-tab="roles">${ico('shield')}<span data-t="Roles">Rôles</span></button>
        <button type="button" class="chip" role="tab" data-tab="settings" data-needs="roles.manage" style="display:none">${ico('server')}<span data-t="Settings">Réglages</span></button>
        <button type="button" class="chip" role="tab" data-tab="audit">${ico('file-text')}<span data-t="Audit log">Journal</span></button>
${ext?.subtabsHtml?.team ?? ''}
      </div>
    </nav>
    <div class="top">
      <h1 id="page-title" data-t="Users">Utilisateurs</h1>
      <div class="top-right">
        <button class="btn" id="sync-dir-btn" title="Reprendre les e-mails et dates de création du service de compte" data-tt="Fetch emails and creation dates from the account service">${ico('refresh-cw')}<span data-t="Sync emails">Actualiser les e-mails</span></button>
        <label class="shield-toggle" title="Shadowban automatiquement tout nouveau compte partageant une IP ou un appareil avec un compte banni ou shadowban" data-tt="Automatically shadowban any new account sharing an IP or device with a banned or shadowbanned account">
          <input type="checkbox" id="auto-shield">
          <span data-t="Block alt accounts">Bloquer les doubles comptes</span>
        </label>
        <label class="shield-toggle" id="auto-guard-wrap" title="Protection automatique 24/7 des salons publics ouverts du hub (incitation au suicide, propos haineux, scam, flood, raids)" data-tt="Automatic 24/7 protection for open public hub rooms (self-harm, hate speech, scams, flood, raids)">
          <input type="checkbox" id="auto-guard">
          <span data-t="Protect public rooms">Protéger les salons publics</span>
        </label>
      </div>
    </div>
    <div class="kpis" id="people-figures">
      <div class="kpi"><div class="kpi-label">${ico('users')}<span data-t="Accounts">Comptes</span></div><div class="kpi-val" id="k-users">-</div></div>
      <div class="kpi"><div class="kpi-label">${ico('sparkles')}<span data-t="New, 72h">Nouveaux, 72 h</span></div><div class="kpi-val violet" id="k-recent">-</div></div>
      <div class="kpi"><div class="kpi-label">${ico('eye-off')}<span data-t="Shadowbanned">Masqués</span></div><div class="kpi-val warn" id="k-shadow">-</div></div>
      <div class="kpi"><div class="kpi-label">${ico('ban')}<span data-t="Banned">Bannis</span></div><div class="kpi-val danger" id="k-ban">-</div></div>
      <div class="kpi"><div class="kpi-label">${ico('user-minus')}<span data-t="Isolations">Isolations</span></div><div class="kpi-val accent" id="k-iso">-</div></div>
      <div class="kpi"><div class="kpi-label">${ico('shield')}<span data-t="Team">Équipe</span></div><div class="kpi-val" id="k-staff">-</div></div>
    </div>

    <section class="panel" id="tab-users">
      <div class="toolbar">
        <div class="search">${ico('search')}<input class="input" id="q" placeholder="Pseudo, e-mail, IP ou ID..." data-tp="Username, email, IP, or ID..." autocomplete="off"></div>
        <div class="dd" id="place-filter"></div>
        <div class="chips">
          <button class="chip active" data-filter="all" data-t="All">Tous</button>
          <button class="chip" data-filter="recent" data-t="New">Nouveaux</button>
          <button class="chip" data-filter="alts" data-t="Alt accounts">Doubles comptes</button>
          <button class="chip" data-filter="shadowbanned" data-t="Shadowbanned">Masqués</button>
          <button class="chip" data-filter="banned" data-t="Banned">Bannis</button>
          <button class="chip" data-filter="staff" data-t="Team">Équipe</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th data-t="Account">Compte</th><th data-t="Address & created">Adresse et création</th><th data-t="Servers & roles">Serveurs et rôles</th><th data-t="Alt accounts">Doubles comptes</th><th data-t="Actions">Actions</th></tr></thead>
          <tbody id="users-body">
            <tr class="skel-row" aria-hidden="true"><td><span class="skel skel-line" style="width:74%"></span></td><td><span class="skel skel-line" style="width:60%"></span></td><td><span class="skel skel-pill"></span></td><td><span class="skel skel-line" style="width:45%"></span></td><td><span class="skel skel-pill"></span></td></tr>
            <tr class="skel-row" aria-hidden="true"><td><span class="skel skel-line" style="width:62%"></span></td><td><span class="skel skel-line" style="width:52%"></span></td><td><span class="skel skel-pill"></span></td><td><span class="skel skel-line" style="width:38%"></span></td><td><span class="skel skel-pill"></span></td></tr>
            <tr class="skel-row" aria-hidden="true"><td><span class="skel skel-line" style="width:80%"></span></td><td><span class="skel skel-line" style="width:64%"></span></td><td><span class="skel skel-pill"></span></td><td><span class="skel skel-line" style="width:42%"></span></td><td><span class="skel skel-pill"></span></td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="panel" id="tab-reports">
      <div class="toolbar">
        <div class="chips" role="group" aria-label="Filtrer par état" data-ta="Filter by status">
          <button class="chip active" id="reports-open" data-t="Open">Ouverts</button>
          <button class="chip" id="reports-all" data-t="All">Tous</button>
        </div>
      </div>
      <div class="games-list" id="reports-list"><div class="skel-stack" aria-hidden="true"><div class="skel-fb"><span class="skel skel-line" style="width:45%"></span><span class="skel skel-line" style="width:82%"></span></div><div class="skel-fb"><span class="skel skel-line" style="width:38%"></span><span class="skel skel-line" style="width:70%"></span></div></div></div>
    </section>

    <section class="panel" id="tab-audio">
      <div class="usage-cards" id="audio-cards"><div class="skel-fb" aria-hidden="true"><span class="skel skel-line" style="width:50%"></span><span class="skel skel-line" style="width:78%"></span></div><div class="skel-fb" aria-hidden="true"><span class="skel skel-line" style="width:44%"></span><span class="skel skel-line" style="width:70%"></span></div></div>
      <div>
        <h2>${ico('monitor')}<span data-t="By platform (7 days)">Par plateforme (7 jours)</span></h2>
        <div class="table-wrap"><table><tbody id="audio-systems"></tbody></table></div>
      </div>
      <div>
        <h2>${ico('flag')}<span data-t="Recent incidents">Derniers incidents</span></h2>
        <div class="table-wrap"><table>
          <thead><tr><th data-t="Date">Date</th><th data-t="Issue">Problème</th><th data-t="Details">Détail</th><th data-t="Device">Appareil</th><th data-t="Account">Compte</th></tr></thead>
          <tbody id="audio-incidents"></tbody>
        </table></div>
      </div>
    </section>

    <section class="panel" id="tab-isolations">
      <div class="iso-form">
        <select class="select" id="iso-a"></select>
        <span class="muted" data-t="never meets">ne croise jamais</span>
        <select class="select" id="iso-b"></select>
        <input class="input" id="iso-reason" placeholder="Raison (ex: conflit personnel)" data-tp="Reason (e.g. personal conflict)">
        <button class="btn btn-accent" id="iso-add">${ico('user-minus')}<span data-t="Isolate pair">Isoler la paire</span></button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th data-t="Isolated pair">Paire isolée</th><th data-t="Reason">Raison</th><th data-t="By">Par</th><th data-t="Action">Action</th></tr></thead>
          <tbody id="iso-body"></tbody>
        </table>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th data-t="Shared signal (address, device, alias)">Signal partagé (adresse, appareil, alias)</th><th data-t="Accounts">Comptes</th></tr></thead>
          <tbody id="alts-body"></tbody>
        </table>
      </div>
    </section>

    <section class="panel" id="tab-roles">
      <div class="toolbar">
        <div class="search">${ico('search')}<input class="input" type="search" id="staff-q" placeholder="Chercher ou ajouter quelqu'un..." data-tp="Search or add someone..." aria-label="Chercher ou ajouter quelqu'un" data-ta="Search or add someone" autocomplete="off"></div>
        ${ext?.rolesToolbarHtml ?? ''}
      </div>
      <div class="table-wrap">
        <table class="staff">
          <thead><tr><th data-t="Member">Membre</th><th data-t="Permissions">Peut faire</th><th></th></tr></thead>
          <tbody id="staff-body"></tbody>
        </table>
      </div>
    </section>

    <section class="panel" id="tab-settings">
      <section class="box server-info-card" id="server-info-card">
        <header>
          <div>
            <h2>${ico('server')}<span data-t="This server">Ce serveur</span></h2>
            <small class="muted" data-t="Share this address so people can join from the browser or Rooftop Desktop (+ Add a server).">Partage cette adresse pour rejoindre depuis le navigateur ou l'app bureau Rooftop (+ Ajouter un serveur).</small>
          </div>
          <span id="server-version-pill"></span>
        </header>
        <div class="server-info-grid">
          <div class="server-info-box">
            <span class="k" data-t="Server address">Adresse du serveur</span>
            <div class="server-info-row">
              <code id="server-addr-val"></code>
              <button class="btn" type="button" id="server-addr-copy">${ico('copy')}<span data-t="Copy">Copier</span></button>
            </div>
          </div>
          <div class="server-info-box">
            <span class="k" data-t="Backup & upgrade">Sauvegarde et mise à jour</span>
            <div class="server-info-row">
              <code id="server-ops-cmd">cd ~/rooftop &amp;&amp; docker compose pull &amp;&amp; docker compose up -d</code>
              <button class="btn" type="button" id="server-ops-copy">${ico('copy')}<span data-t="Copy">Copier</span></button>
            </div>
          </div>
        </div>
      </section>
      <section class="box smtp-card" id="auth-methods-card" data-needs="roles.manage" style="display:none">
        <header>
          <div>
            <h2>${ico('log-in')}<span data-t="Login methods">Méthodes de connexion</span></h2>
            <small class="muted" data-t="Choose how people sign in to this server. Changes apply immediately with zero restart.">Choisis comment les utilisateurs se connectent à ce serveur. Les changements s'appliquent immédiatement sans redémarrage.</small>
          </div>
          <span id="auth-methods-pill"></span>
        </header>
        <p class="smtp-warn-banner" id="am-smtp-warn" hidden></p>
        <form id="auth-methods-form" class="auth-methods-grid">
          <label class="perm-row">
            <span><strong data-t="Email + 6-digit code">E-mail + code à 6 chiffres</strong><br><span class="muted" data-t="Passwordless code sent via SMTP (or printed in container logs for owner bootstrap).">Code sans mot de passe envoyé par SMTP (ou affiché dans les journaux pour le propriétaire).</span></span>
            <input type="checkbox" id="am-code">
          </label>
          <label class="perm-row">
            <span><strong data-t="Email + password">E-mail + mot de passe</strong><br><span class="muted" data-t="Classic password accounts hashed with Argon2id. Works with zero SMTP server.">Comptes classiques par mot de passe chiffré (Argon2id). Fonctionne sans serveur SMTP.</span></span>
            <input type="checkbox" id="am-password">
          </label>
          <label class="perm-row">
            <span><strong data-t="Passkey">Passkey</strong><br><span class="muted" data-t="Sign in with Face ID, Touch ID, Windows Hello, or a hardware security key.">Connexion par Face ID, Touch ID, Windows Hello ou clé de sécurité.</span></span>
            <input type="checkbox" id="am-passkey">
          </label>
          <div class="smtp-actions">
            <button class="btn btn-accent" type="submit" id="am-save">${ico('check')}<span data-t="Save login methods">Enregistrer</span></button>
            <button class="btn btn-danger" type="button" id="am-clear" hidden>${ico('trash-2')}<span data-t="Reset to defaults">Réinitialiser</span></button>
          </div>
        </form>
        <p class="smtp-msg muted" id="am-msg" role="status" hidden></p>
      </section>
      <section class="box smtp-card" id="smtp-card" data-needs="roles.manage" style="display:none">
        <header>
          <div>
            <h2>${ico('send')}<span data-t="Email (SMTP)">E-mail (SMTP)</span></h2>
            <small class="muted" id="smtp-note" data-t="6-digit login codes. Works with any standard SMTP server (Brevo, Resend, Mailgun, SES, Postmark, OVH, Fastmail...).">Codes de connexion à 6 chiffres. Fonctionne avec tout serveur SMTP standard (Brevo, Resend, Mailgun, SES, Postmark, OVH, Fastmail...).</small>
          </div>
          <span id="smtp-pill"></span>
        </header>
        <form id="smtp-form" class="smtp-grid" autocomplete="off">
          <label class="smtp-field"><span data-t="SMTP host">Hôte SMTP</span><input class="input" id="smtp-host" type="text" maxlength="253" placeholder="smtp.example.com" autocomplete="off"></label>
          <label class="smtp-field"><span data-t="Port">Port</span><input class="input" id="smtp-port" type="number" min="1" max="65535" value="587" autocomplete="off"></label>
          <label class="smtp-field"><span data-t="Security">Sécurité</span><select class="select" id="smtp-secure"><option value="0" data-t="STARTTLS (587)">STARTTLS (587)</option><option value="1" data-t="SSL/TLS (465)">SSL/TLS (465)</option></select></label>
          <label class="smtp-field"><span data-t="Sender (From)">Expéditeur (From)</span><input class="input" id="smtp-from" type="text" maxlength="254" placeholder="Rooftop <noreply@example.com>" autocomplete="off"></label>
          <label class="smtp-field"><span data-t="Username">Identifiant</span><input class="input" id="smtp-user" type="text" maxlength="254" placeholder="noreply@example.com" autocomplete="off"></label>
          <label class="smtp-field"><span data-t="Password">Mot de passe</span><input class="input" id="smtp-pass" type="password" maxlength="512" placeholder="Mot de passe SMTP" data-tp="SMTP password" autocomplete="new-password"></label>
          <div class="smtp-actions">
            <button class="btn btn-accent" type="submit" id="smtp-save">${ico('check')}<span data-t="Save SMTP">Enregistrer SMTP</span></button>
            <button class="btn btn-danger" type="button" id="smtp-clear" hidden>${ico('trash-2')}<span data-t="Reset SMTP">Réinitialiser SMTP</span></button>
          </div>
        </form>
        <div class="smtp-test">
          <input class="input" id="smtp-test-to" type="email" maxlength="254" placeholder="Adresse e-mail de test" data-tp="Test recipient email" aria-label="Adresse e-mail de test" data-ta="Test recipient email" autocomplete="off">
          <button class="btn" type="button" id="smtp-test-btn">${ico('send')}<span data-t="Send test email">Envoyer un e-mail de test</span></button>
        </div>
        <p class="smtp-msg muted" id="smtp-msg" role="status" hidden></p>
      </section>
    </section>

    <section class="panel" id="tab-home">
      <div class="down-now" id="home-down" role="alert" hidden></div>
      <header class="cockpit-head">
        <div class="cockpit-brand">
          <span class="cockpit-ico" aria-hidden="true">${ico('layout-dashboard')}</span>
          <div><h1 data-t="Dashboard">Dashboard</h1><p id="home-scope" data-t="Rooftop server">Serveur Rooftop</p></div>
        </div>
        <div class="cockpit-links">
          <span id="home-status"></span>
          <button class="btn" type="button" id="home-copy-url" title="Copier l'adresse du serveur" data-tt="Copy server address">${ico('copy')}<span data-t="Copy address">Copier l'adresse</span></button>
          <a class="btn" href="https://rooftop.gg" target="_blank" rel="noopener" title="Ouvrir rooftop.gg" data-tt="Open rooftop.gg">${ico('globe')}<span data-t="Website">Site</span></a>
          <a class="btn" href="https://github.com/rooftop-gg/rooftop" target="_blank" rel="noopener" title="Dépôt GitHub Rooftop" data-tt="Rooftop GitHub repository">${ico('github')}<span>GitHub</span></a>
        </div>
      </header>
      <div class="cockpit-grid" id="home-cockpit"><p class="muted" data-t="Loading...">Chargement...</p></div>
    </section>

    <section class="panel" id="tab-live">
      <section class="box"><header><div class="live-head"><h2 data-t="Rooftop live">Rooftop en direct</h2><span id="live-pills"></span></div><small class="muted" id="live-at"></small></header><div id="live-now"><div class="skel-stack" aria-hidden="true"><div class="skel-fb"><span class="skel skel-line" style="width:42%"></span><span class="skel skel-line" style="width:76%"></span></div></div></div></section>
      <section class="box" id="live-nodes-box" hidden><header><div class="live-head"><h2 data-t="Voice nodes">Nœuds vocaux</h2><span id="live-nodes-pills"></span></div><div class="live-head"><small class="muted" id="live-nodes-at"></small><button class="btn" type="button" id="live-open-nodes">${ico('server')}<span data-t="Nodes & load">Nœuds et charge</span></button></div></header><div class="mons" id="live-nodes"></div></section>
      <div class="cols" id="live-ops-cols">
        <section class="box"><header><div><h2 data-t="24h health & uptime">Santé et disponibilité 24 h</h2></div><span id="home-up"></span></header><div class="mons" id="home-monitors"></div></section>
        <section class="box"><header><div><h2 data-t="Alert stream">Flux d'alertes</h2><small class="muted" data-t="Errors, deployments, and activity">Erreurs, déploiements et activité</small></div><div class="chips" id="home-alert-kinds" role="group" aria-label="Filtrer les alertes" data-ta="Filter alerts"></div></header><div class="feeds" id="home-alerts"></div></section>
      </div>
    </section>

    <section class="panel" id="tab-nodes">
      <div class="page-head">
        <div>
          <h1 data-t="Nodes & load">Nœuds et charge</h1>
          <p data-t="Application hosts, regional servers, and voice/video media relays.">Serveurs hôtes, régions autonomes et relais média vocal et vidéo.</p>
        </div>
        <span id="nodes-status"></span>
        <small class="muted" id="nodes-at"></small>
        <button class="btn" type="button" id="nodes-refresh">${ico('refresh-cw')}<span data-t="Refresh">Actualiser</span></button>
      </div>
      <div class="kpis four" id="nodes-kpis"></div>
      <section class="nodes-section">
        <header class="nodes-sec-head"><h2>${ico('server')}<span data-t="Application hosts">Serveurs hôtes</span></h2></header>
        <div class="node-grid" id="nodes-hosts"><div class="skel-fb" aria-hidden="true"><span class="skel skel-line" style="width:45%"></span><span class="skel skel-line" style="width:82%"></span></div></div>
      </section>
      <section class="nodes-section">
        <header class="nodes-sec-head"><h2>${ico('volume-2')}<span data-t="Voice & video relays">Relais vocal et vidéo</span></h2></header>
        <div class="node-grid media-grid" id="nodes-media"><div class="skel-fb" aria-hidden="true"><span class="skel skel-line" style="width:40%"></span><span class="skel skel-line" style="width:70%"></span></div></div>
      </section>
    </section>

    <section class="panel" id="tab-audit">
      <div class="toolbar">
        <div class="search">${ico('search')}<input class="input" id="audit-q" type="search" placeholder="Acteur, cible, action ou raison..." data-tp="Actor, target, action, or reason..." aria-label="Rechercher dans le journal" data-ta="Search audit log" autocomplete="off"></div>
        <a class="btn" href="/api/admin/audit?format=csv">${ico('download')}<span data-t="Export CSV">Exporter CSV</span></a>
        <button class="btn btn-danger" id="audit-clear" style="display:none">${ico('trash-2')}<span data-t="Clear log">Vider le journal</span></button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th data-t="Date">Date</th><th data-t="Actor">Acteur</th><th data-t="Action">Action</th><th data-t="Target">Cible</th><th data-t="Reason">Raison</th><th></th></tr></thead>
          <tbody id="audit-body"></tbody>
        </table>
      </div>
    </section>
${ext?.panelsHtml ?? ''}
  </main>
</div>`

/** Instance admin modals + optional extension modals. */
export const popups = (ext?: AdminExtensionUI): string => `<div class="modal-bg" id="inspect-modal">
  <div class="modal im-window" role="dialog" aria-modal="true" aria-labelledby="im-title">
    <header class="im-head">
      <div class="im-hero" id="im-hero">
        <div class="im-hero-text">
          <h2 id="im-title" data-t="Account file">Dossier du compte</h2>
        </div>
      </div>
      <div class="im-head-acts">
        <button class="btn im-back" type="button" id="im-back" hidden>${ico('arrow-left')}<span></span></button>
        <button class="btn btn-icon" type="button" id="im-link" hidden title="Copier le lien du profil" data-tt="Copy profile link" aria-label="Copier le lien du profil" data-ta="Copy profile link">${ico('link')}</button>
        <button class="btn btn-icon" type="button" id="im-x" aria-label="Fermer" data-ta="Close">${ico('x')}</button>
      </div>
    </header>
    <div class="im-body" id="im-body"></div>
    <div class="im-foot">
      <div class="actions" id="im-acts" style="margin-inline-end:auto"></div>
      <button class="btn" type="button" id="im-close" data-t="Close">Fermer</button>
    </div>
  </div>
</div>

<div class="modal-bg" id="sanction-modal">
  <div class="modal">
    <h2 id="sm-title" data-t="Sanction">Sanction</h2>
    <div id="sm-dur-wrap">
      <div class="muted" style="margin-bottom:8px" data-t="Duration">Durée</div>
      <div class="chips" id="sm-durations" style="margin-bottom:12px">
        <button class="chip" data-h="24" data-t="24h">24h</button>
        <button class="chip" data-h="168" data-t="7 days">7 jours</button>
        <button class="chip" data-h="720" data-t="30 days">30 jours</button>
        <button class="chip active" data-h="0" data-t="Permanent">Permanent</button>
      </div>
    </div>
    <div class="muted" style="margin-bottom:8px" data-t="Quick reason">Motif rapide</div>
    <div class="chips" id="sm-presets" style="margin-bottom:10px">
      <button class="chip" data-r="Alt en boucle" data-t="Repeat alt" data-tr="Repeat alt">Alt en boucle</button>
      <button class="chip" data-r="Spam" data-t="Spam" data-tr="Spam">Spam</button>
      <button class="chip" data-r="Harcèlement" data-t="Harassment" data-tr="Harassment">Harcèlement</button>
      <button class="chip" data-r="Abus" data-t="Abuse" data-tr="Abuse">Abus</button>
    </div>
    <input class="input" id="sm-reason" placeholder="Note interne (journal d'audit)" data-tp="Internal note (audit log)" style="width:100%">
    <div class="modal-foot">
      <button class="btn" id="sm-cancel" data-t="Cancel">Annuler</button>
      <button class="btn btn-accent" id="sm-save" data-t="Confirm">Confirmer</button>
    </div>
  </div>
</div>

<div class="modal-bg" id="role-modal">
  <div class="modal">
    <h2 id="rm-title" data-t="Rooftop Team">Équipe Rooftop</h2>
    <select class="select" id="rm-role" style="width:100%"></select>
    <div class="perm-list" id="rm-perms"></div>
    <input class="input" id="rm-reason" placeholder="Raison (journal d'audit)" data-tp="Reason (audit log)" style="width:100%">
    <div class="modal-foot">
      <button class="btn" id="rm-cancel" data-t="Close">Fermer</button>
      <button class="btn btn-accent" id="rm-save" data-t="Save">Enregistrer</button>
    </div>
  </div>
</div>
${ext?.modalsHtml ?? ''}
<div class="modal-bg" id="ask-modal">
  <form class="modal" role="dialog" aria-modal="true" aria-labelledby="ask-title">
    <h2 id="ask-title"></h2>
    <p id="ask-text"></p>
    <input class="input" id="ask-input" autocomplete="off" aria-labelledby="ask-title" style="width:100%">
    <div class="modal-foot">
      <button class="btn" type="button" id="ask-no" data-t="Cancel">Annuler</button>
      <button class="btn btn-accent" id="ask-yes"></button>
    </div>
  </form>
</div>
<div class="lightbox" id="lightbox" role="dialog" aria-modal="true" aria-label="Capture en grand" data-ta="Full-size screenshot"><button class="btn btn-icon" type="button" aria-label="Fermer" data-ta="Close">${ico('x')}</button><img alt=""></div>
<div class="toast" id="toast" role="status"></div>`
