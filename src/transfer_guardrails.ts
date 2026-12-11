export type ConfirmationResult = "approved" | "declined" | "unavailable";

export type TransferConfirmer = (summary: string) => Promise<ConfirmationResult>;

export interface TransferGuardrailConfig {
  maxTransferCents: number;
  maxDailyCents: number;
  allowedDestinationUids: Set<string> | null;
  requireHumanConfirmation: boolean;
}

export interface GuardedTransferFields {
  external_uid: string;
  source_synthetic_account_uid: string;
  destination_synthetic_account_uid: string;
  usd_transfer_amount: string;
  wire?: unknown;
  ach?: unknown;
  instant_payment?: unknown;
}

export const MAX_EXTERNAL_UID_LENGTH = 255;
export const USD_AMOUNT_PATTERN = /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/;
const DEFAULT_MAX_TRANSFER_USD = "1000.00";
const DEFAULT_MAX_DAILY_USD = "5000.00";
const DAY_MS = 24 * 60 * 60 * 1000;

export function parseUsdToCents(amount: string): number | null {
  if (typeof amount !== "string" || !USD_AMOUNT_PATTERN.test(amount)) {
    return null;
  }
  const [whole, fraction = ""] = amount.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function parseCapEnv(name: string, value: string | undefined, fallback: string) {
  const cents = parseUsdToCents((value ?? fallback).trim());
  if (cents === null || cents <= 0) {
    throw new Error(
      `Invalid ${name}: expected a positive USD amount with up to 2 decimals`,
    );
  }
  return cents;
}

export function loadTransferGuardrailConfig(
  env: NodeJS.ProcessEnv = process.env,
): TransferGuardrailConfig {
  const maxTransferCents = parseCapEnv(
    "NEWLINE_TRANSFER_MAX_USD",
    env.NEWLINE_TRANSFER_MAX_USD,
    DEFAULT_MAX_TRANSFER_USD,
  );
  const maxDailyCents = parseCapEnv(
    "NEWLINE_TRANSFER_DAILY_MAX_USD",
    env.NEWLINE_TRANSFER_DAILY_MAX_USD,
    DEFAULT_MAX_DAILY_USD,
  );

  const rawAllowlist = (env.NEWLINE_TRANSFER_ALLOWED_DESTINATION_UIDS ?? "").trim();
  const allowlist = rawAllowlist
    .split(",")
    .map((uid) => uid.trim())
    .filter((uid) => uid.length > 0);
  if (rawAllowlist && allowlist.length === 0) {
    throw new Error(
      "Invalid NEWLINE_TRANSFER_ALLOWED_DESTINATION_UIDS: expected a comma-separated list of synthetic account UIDs",
    );
  }
  const allowedDestinationUids = allowlist.length > 0 ? new Set(allowlist) : null;

  const confirmationMode = (env.NEWLINE_TRANSFER_HUMAN_CONFIRMATION ?? "required")
    .trim()
    .toLowerCase();
  if (confirmationMode !== "required" && confirmationMode !== "disabled") {
    throw new Error(
      "Invalid NEWLINE_TRANSFER_HUMAN_CONFIRMATION: expected 'required' or 'disabled'",
    );
  }
  if (confirmationMode === "disabled" && !allowedDestinationUids) {
    throw new Error(
      "NEWLINE_TRANSFER_HUMAN_CONFIRMATION=disabled requires NEWLINE_TRANSFER_ALLOWED_DESTINATION_UIDS to be set",
    );
  }

  return {
    maxTransferCents,
    maxDailyCents,
    allowedDestinationUids,
    requireHumanConfirmation: confirmationMode === "required",
  };
}

export interface Reservation {
  at: number;
  cents: number;
  externalUid: string;
}

export class TransferGuard {
  private reservations: Reservation[] = [];

  constructor(
    readonly config: TransferGuardrailConfig,
    readonly now: () => number = Date.now,
  ) {}

  private spentInWindow(): number {
    const cutoff = this.now() - DAY_MS;
    this.reservations = this.reservations.filter((r) => r.at > cutoff);
    return this.reservations.reduce((sum, r) => sum + r.cents, 0);
  }

  /**
   * Validates a transfer and, if allowed, reserves its amount against the
   * rolling 24h cap. Returns the reservation or a rejection reason.
   */
  reserve(
    payload: GuardedTransferFields,
  ): { ok: true; reservation: Reservation } | { ok: false; reason: string } {
    const cents = parseUsdToCents(payload.usd_transfer_amount);
    if (cents === null || cents <= 0) {
      return {
        ok: false,
        reason:
          "usd_transfer_amount must be a positive USD amount with up to 2 decimals (e.g. 125.50)",
      };
    }
    if (cents > this.config.maxTransferCents) {
      return {
        ok: false,
        reason: `usd_transfer_amount exceeds the per-transfer limit of ${(this.config.maxTransferCents / 100).toFixed(2)} USD`,
      };
    }
    const rails = [payload.wire, payload.ach, payload.instant_payment].filter(
      (rail) => rail !== undefined && rail !== null,
    );
    if (rails.length > 1) {
      return {
        ok: false,
        reason: "Specify at most one of wire, ach or instant_payment",
      };
    }
    if (
      !payload.source_synthetic_account_uid ||
      !payload.destination_synthetic_account_uid ||
      payload.source_synthetic_account_uid ===
        payload.destination_synthetic_account_uid
    ) {
      return {
        ok: false,
        reason: "Source and destination synthetic accounts must be different",
      };
    }
    const allowlist = this.config.allowedDestinationUids;
    if (allowlist && !allowlist.has(payload.destination_synthetic_account_uid)) {
      return {
        ok: false,
        reason:
          "destination_synthetic_account_uid is not in the operator-approved destination allowlist",
      };
    }
    if (
      !payload.external_uid ||
      payload.external_uid.length > MAX_EXTERNAL_UID_LENGTH
    ) {
      return {
        ok: false,
        reason: `external_uid must be 1-${MAX_EXTERNAL_UID_LENGTH} characters`,
      };
    }
    const spent = this.spentInWindow();
    if (this.reservations.some((r) => r.externalUid === payload.external_uid)) {
      return {
        ok: false,
        reason: "external_uid must be unique; a transfer with this external_uid is awaiting approval or was submitted in the last 24h",
      };
    }
    if (spent + cents > this.config.maxDailyCents) {
      return {
        ok: false,
        reason: `Transfer would exceed the rolling 24h limit of ${(this.config.maxDailyCents / 100).toFixed(2)} USD`,
      };
    }

    const reservation = {
      at: this.now(),
      cents,
      externalUid: payload.external_uid,
    };
    this.reservations.push(reservation);
    return { ok: true, reservation };
  }

  release(reservation: Reservation) {
    this.reservations = this.reservations.filter((r) => r !== reservation);
  }
}
