/**
 * Risk gate + amount cap for the Devnet USDC transfer harness.
 * Devnet only — never mainnet.
 */
import { MAX_USDC_AMOUNT, MAX_USDC_BASE_UNITS, USDC_DECIMALS } from './constants.ts';

export type RiskVerdictLike = 'LOW_CONCERN' | 'ELEVATED' | 'HIGH_CONCERN' | 'INSUFFICIENT_DATA' | string;

export interface GateInput {
  verdict: RiskVerdictLike;
  amountUsdc: number;
}

export interface GateResult {
  allowed: boolean;
  reason: string;
  amountUsdc: number;
  amountBaseUnits: bigint;
}

export function usdcToBaseUnits(amountUsdc: number): bigint {
  if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
    throw new Error('amount must be a positive finite number of USDC');
  }
  // Avoid float drift for common fractions by rounding to nearest base unit.
  const scaled = Math.round(amountUsdc * 10 ** USDC_DECIMALS);
  return BigInt(scaled);
}

/** Enforce the 5 USDC hard cap. */
export function assertAmountWithinCap(amountUsdc: number): bigint {
  if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
    throw new Error('amount must be a positive finite number of USDC');
  }
  if (amountUsdc > MAX_USDC_AMOUNT) {
    throw new Error(`amount ${amountUsdc} USDC exceeds the hard cap of ${MAX_USDC_AMOUNT} USDC`);
  }
  const base = usdcToBaseUnits(amountUsdc);
  if (base > MAX_USDC_BASE_UNITS) {
    throw new Error(`amount base units exceed hard cap of ${MAX_USDC_BASE_UNITS.toString()}`);
  }
  return base;
}

/**
 * Gate a risk-checked Devnet transfer.
 * HIGH_CONCERN (and INSUFFICIENT_DATA) stop the flow; ELEVATED/LOW_CONCERN may proceed under the amount cap.
 */
export function gateDevnetTransfer(input: GateInput): GateResult {
  let amountBaseUnits: bigint;
  try {
    amountBaseUnits = assertAmountWithinCap(input.amountUsdc);
  } catch (error) {
    return {
      allowed: false,
      reason: error instanceof Error ? error.message : String(error),
      amountUsdc: input.amountUsdc,
      amountBaseUnits: 0n,
    };
  }

  const verdict = String(input.verdict || '').toUpperCase();
  if (verdict === 'HIGH_CONCERN') {
    return {
      allowed: false,
      reason: 'Risk verdict is HIGH_CONCERN; Devnet transfer stopped.',
      amountUsdc: input.amountUsdc,
      amountBaseUnits,
    };
  }
  if (verdict === 'INSUFFICIENT_DATA') {
    return {
      allowed: false,
      reason: 'Risk verdict is INSUFFICIENT_DATA; Devnet transfer stopped.',
      amountUsdc: input.amountUsdc,
      amountBaseUnits,
    };
  }
  if (verdict !== 'LOW_CONCERN' && verdict !== 'ELEVATED') {
    return {
      allowed: false,
      reason: `Unrecognized risk verdict ${input.verdict}; Devnet transfer stopped.`,
      amountUsdc: input.amountUsdc,
      amountBaseUnits,
    };
  }

  return {
    allowed: true,
    reason: `Risk verdict ${verdict} passed the Devnet transfer gate under the ${MAX_USDC_AMOUNT} USDC cap.`,
    amountUsdc: input.amountUsdc,
    amountBaseUnits,
  };
}
