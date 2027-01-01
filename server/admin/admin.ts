// Server administration for Rooftop:
// RBAC with granular permissions, per-server (place) role promotion (member/mod/admin),
// verified account emails & creation dates, 14-day rotating HMAC IP/subnet fingerprints (zero raw IPs stored),
// recent-signup alt reconciliation, timed shadowbans, mutual isolation, Auto-Shield, CSV audit export,
// auth-gated /admin UI, and an optional runtime extension hook (ROOFTOP_ADMIN_EXTENSION).
import { presentCommunications } from '../counts/communications'
import { metricQuery } from '../counts/usage-metrics'
import { readBoundedJson, readBoundedText } from '../host/front/body'
import { reportRateKey } from '../host/front/telemetry'
import {
  classifyErrorStream,
  CONFIRMED_CRASH_WHERE_TAGS,
  CRASH_WHERE_TAGS,
  feedbackSent,
  INFERRED_CRASH_WHERE_TAGS,
  incidentFingerprint,
  incidentResolved,
  maskedKeyReport,
  scrubSensitiveText,
} from '../services/zenhook'
import { openAlts } from './alts'
import { openAnswer } from './answers/answer'
import { rawJson, readBody, sameOrigin, SEC_HEADERS } from './answers/http'
import { openAudit } from './audit'
import { openDashboard } from './dashboard'
import { openDoor } from './door'
import { openDossier } from './dossier'
import { loadAdminExtensionFactory } from './extension'
import { openFaces } from './faces'
import { openForget } from './forget'
import { openHandles } from './handles'
import { openInventory } from './inventory'
import { openProfiles } from './profiles'
import { openSanctions } from './sanctions'
import { openSignals } from './signals'
import { openState } from './state'
import { openStream } from './stream'
import { openTeam } from './team'
import type { AdminHooks, Office, Parts } from './types'

export function openAdmin(dbPath: string, hooks: AdminHooks) {
  const office = openState(dbPath, hooks) as Office
  const parts: Omit<Parts, 'dashboard' | 'stream' | 'faces' | 'extension'> = {
    audit: openAudit(office),
    team: openTeam(office),
    sanctions: openSanctions(office),
    profiles: openProfiles(office),
    handles: openHandles(office),
    signals: openSignals(office),
    inventory: openInventory(office),
    alts: openAlts(office),
    dossier: openDossier(office),
    forget: openForget(office),
    door: openDoor(office),
  }
  Object.assign(office, parts)
  office.stream = openStream(office)
  office.faces = openFaces(office)
  office.dashboard = openDashboard(office)
  office.extension = null

  const extFactory = loadAdminExtensionFactory(hooks.extension ?? process.env.ROOFTOP_ADMIN_EXTENSION)
  if (extFactory) {
    office.extension = extFactory({
      office,
      helpers: {
        readBody,
        readBoundedJson,
        readBoundedText,
        rawJson,
        sameOrigin,
        SEC_HEADERS,
        metricQuery: (platform, period) => metricQuery(platform, period),
        presentCommunications: (series, names) => presentCommunications(series as Parameters<typeof presentCommunications>[0], names),
        reportRateKey,
        feedbackSent,
        incidentResolved,
        classifyErrorStream,
        incidentFingerprint,
        maskedKeyReport,
        scrubSensitiveText,
        CONFIRMED_CRASH_WHERE_TAGS,
        INFERRED_CRASH_WHERE_TAGS,
        CRASH_WHERE_TAGS,
      },
    })
  }

  const { effectiveRole, effectivePermissions, teamByName, hasPermission, setRole, together: teamTogether } = office.team
  const { accountCreatedAt, recordProfile } = office.profiles
  const { recordHandleChange, handleHistoryOf } = office.handles
  const { reconcileAccount, linkedAccounts } = office.alts

  return {
    effectiveRole,
    effectivePermissions,
    teamByName,
    hasPermission,
    setRole,
    teamTogether,
    accountCreatedAt,
    recordProfile,
    recordHandleChange,
    handleHistoryOf,
    reconcileAccount,
    linkedAccounts,
    ...office.sanctions,
    ...office.forget,
    ...office.audit,
    ...office.inventory,
    ...office.signals,
    ...office.dossier,
    extension: office.extension,
    handle: openAnswer(office),
    isOpen: office.door.isOpen,
    beatPages: office.stream.beat,
    close: () => {
      office.extension?.stop?.()
      office.stream.stop()
      office.db.close(true)
    },
  }
}

export type Admin = ReturnType<typeof openAdmin>
