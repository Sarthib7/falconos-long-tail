/**
 * Allowlisted read-only Solana MCP/Mesh tool calls for the ask agent.
 * Write / signing / funding tools are refused.
 */
import { CoinGeckoError, redactSecrets } from './errors.ts';

export const SOLANA_READONLY_ALLOWLIST = Object.freeze([
  'falcon_public_graph',
  'falcon_wallet_status',
  'falcon_decode_transaction',
  'falcon_self_test',
  'falcon_research_case',
  'falcon_replay_research_case',
  'falcon_research_source',
] as const);

export type SolanaReadonlyTool = (typeof SOLANA_READONLY_ALLOWLIST)[number];

const WRITE_DENYLIST = Object.freeze([
  'falcon_prepare_transaction',
  'falcon_submit_signed',
  'falcon_check_receipt',
  'falcon_connect',
  'falcon_connect_verify',
  'falcon_disconnect',
  'falcon_reserve_decision',
  'falcon_refresh_evidence',
  'falcon_adopt_research_case',
  'falcon_review_research_case',
  'falcon_cfo_overview',
  'falcon_cfo_mandate',
  'falcon_cfo_capture',
  'falcon_cfo_plan',
  'falcon_cfo_prepare',
  'falcon_cfo_register_signed',
  'falcon_cfo_relay',
  'falcon_cfo_reconcile',
  'falcon_cfo_monitor',
  'falcon_cfo_record',
  'falcon_cfo_decision_trace',
  'falcon_lending_bot_overview',
  'falcon_lending_bot_capture',
  'falcon_lending_bot_start',
  'falcon_lending_bot_pause',
  'falcon_lending_bot_withdraw',
  'falcon_lending_bot_reconcile',
  'falcon_lending_bot_fee_claim',
  'falcon_yield_opportunities',
  'falcon_activity',
] as const);

export function isSolanaReadonlyTool(name: string): name is SolanaReadonlyTool {
  return (SOLANA_READONLY_ALLOWLIST as readonly string[]).includes(name);
}

export function assertSolanaReadonlyTool(name: string): asserts name is SolanaReadonlyTool {
  if ((WRITE_DENYLIST as readonly string[]).includes(name) || !isSolanaReadonlyTool(name)) {
    throw new CoinGeckoError(
      'CONFIG_ERROR',
      `Solana tool ${name} is not on the ask-agent read-only allowlist and was refused`,
    );
  }
}

const UUID_SHAPE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Map allowlisted MCP tools to Mesh public HTTP paths — methods and paths must
    match the Mesh contract exactly: wallet status and transaction decode are
    POST-only, and public research lives under /v1/public/research/near. */
function meshRouteFor(
  tool: SolanaReadonlyTool,
  args: Record<string, unknown> = {},
): { method: 'GET' | 'POST'; path: string } | null {
  switch (tool) {
    case 'falcon_public_graph':
      return { method: 'GET', path: '/v1/graph' };
    case 'falcon_wallet_status':
      return { method: 'POST', path: '/v1/wallet/status' };
    case 'falcon_self_test':
      return null; // metadata-only; return local stub
    case 'falcon_decode_transaction':
      return { method: 'POST', path: '/v1/transactions/decode' };
    case 'falcon_research_case': {
      const caseId = typeof args.caseId === 'string' && UUID_SHAPE.test(args.caseId) ? args.caseId : null;
      return {
        method: 'GET',
        path: caseId ? `/v1/public/research/near/cases/${caseId}` : '/v1/public/research/near/case',
      };
    }
    case 'falcon_replay_research_case':
      return { method: 'POST', path: '/v1/public/research/near/replay' };
    case 'falcon_research_source': {
      const revisionId =
        typeof args.revisionId === 'string' && UUID_SHAPE.test(args.revisionId) ? args.revisionId : null;
      if (!revisionId) return null;
      return { method: 'GET', path: `/v1/public/research/near/sources/${revisionId}` };
    }
    default:
      return null;
  }
}

export interface SolanaToolCallResult {
  tool: string;
  ok: boolean;
  refused?: boolean;
  status?: number;
  body: Record<string, unknown>;
}

export async function callSolanaReadonlyTool(
  tool: string,
  args: Record<string, unknown> = {},
  options: {
    offline?: boolean;
    meshApiUrl?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<SolanaToolCallResult> {
  try {
    assertSolanaReadonlyTool(tool);
  } catch (error) {
    return {
      tool,
      ok: false,
      refused: true,
      body: {
        error: {
          code: 'REFUSED',
          message: error instanceof Error ? error.message : String(error),
        },
      },
    };
  }

  if (options.offline) {
    return {
      tool,
      ok: true,
      body: {
        kind: 'solana_readonly_fixture',
        tool,
        note: 'Fixture mode: Solana read-only tool was not dispatched to Mesh.',
        args,
      },
    };
  }

  if (tool === 'falcon_self_test') {
    return {
      tool,
      ok: true,
      body: {
        kind: 'solana_readonly_local',
        tool,
        readiness: 'not_checked',
        note: 'Local metadata stub; ask agent does not claim Mesh health.',
      },
    };
  }

  const meshApiUrl = (options.meshApiUrl || process.env.FALCON_MESH_API_URL || '').trim().replace(/\/$/, '');
  if (!meshApiUrl) {
    return {
      tool,
      ok: false,
      body: {
        error: {
          code: 'MESH_UNAVAILABLE',
          message: 'FALCON_MESH_API_URL is not set; skipped Solana read-only call.',
        },
      },
    };
  }

  const route = meshRouteFor(tool, args ?? {});
  if (!route) {
    return {
      tool,
      ok: false,
      body: { error: { code: 'NO_ROUTE', message: `No Mesh route mapped for ${tool}` } },
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(`${meshApiUrl}${route.path}`, {
      method: route.method,
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: route.method === 'POST' ? JSON.stringify(args ?? {}) : undefined,
    });
    const text = await response.text();
    let body: Record<string, unknown>;
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      body = { raw: redactSecrets(text.slice(0, 500)) };
    }
    return { tool, ok: response.ok, status: response.status, body };
  } catch (error) {
    return {
      tool,
      ok: false,
      body: {
        error: {
          code: 'NETWORK_ERROR',
          message: redactSecrets(error instanceof Error ? error.message : String(error)),
        },
      },
    };
  }
}
