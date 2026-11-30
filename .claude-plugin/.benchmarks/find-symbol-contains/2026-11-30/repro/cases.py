"""Actor-facing cases: prompt + fixture only. Expectations live in ../grading.json."""

INVOICE = """export class InvoiceValidator {
  constructor(private readonly tolerance: number) {}

  validate(invoice: Invoice): void {
    const sum = this.sum(invoice.lines);
    if (Math.abs(sum - invoice.total) > this.tolerance) {
      throw new Error("invoice total mismatch");
    }
  }

  sum(lines: InvoiceLine[]): number {
    return lines.reduce((acc, l) => acc + l.amount, 0);
  }
}
"""

RETRY = """export class RetryPolicy {
  private retryBudget: number;

  constructor(budget: number, private readonly backoffCeiling: number) {
    this.retryBudget = budget;
  }

  nextDelay(attempt: number, jitterSeed: number): number {
    const base = Math.min(2 ** attempt * 100, this.backoffCeiling);
    return base + computeJitter(jitterSeed);
  }

  consume(): boolean {
    if (this.retryBudget <= 0) return false;
    this.retryBudget -= 1;
    return true;
  }
}

export function computeJitter(jitterSeed: number): number {
  return (jitterSeed * 7919) % 97;
}
"""

GATEWAY = """import { PAYMENT_TIMEOUT_MS } from "../config/constants";

export class PaymentGateway {
  async charge(amount: number): Promise<Receipt> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PAYMENT_TIMEOUT_MS);
    try {
      return await this.client.post("/charge", { amount }, { signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}
"""

CONSTANTS = """export const PAYMENT_TIMEOUT_MS = Number(process.env.PAYMENT_TIMEOUT_MS ?? 30000);
export const MAX_LINES = 500;
"""

SETTINGS = """payments:
  provider: stripe
  env:
    PAYMENT_TIMEOUT_MS: 45000
    RETRIES: 3
"""

REPORTS = """export class ReportBuilder {
  // TODO(alice): paginate large reports
  build(rows: Row[]): Report {
    // TODO: drop once v2 ships
    return { rows };
  }

  // TODO(bob): cache the header
  header(): string {
    return "report";
  }
}
"""

FILES = {
    "src/billing/invoice.ts": INVOICE,
    "src/billing/retry.ts": RETRY,
    "src/payments/gateway.ts": GATEWAY,
    "src/config/constants.ts": CONSTANTS,
    "src/reports/builder.ts": REPORTS,
    "config/settings.yml": SETTINGS,
}

# Indexed chunks (config/settings.yml is not indexed: its hits are `uncovered`).
CHUNKS = [
    {"path": "src/billing/invoice.ts", "id": "InvoiceValidator", "start": 1, "end": 14},
    {"path": "src/billing/invoice.ts", "id": "InvoiceValidator#validate", "start": 4, "end": 9},
    {"path": "src/billing/invoice.ts", "id": "InvoiceValidator#sum", "start": 11, "end": 13},
    {"path": "src/billing/retry.ts", "id": "RetryPolicy", "start": 1, "end": 18},
    {"path": "src/billing/retry.ts", "id": "RetryPolicy#constructor", "start": 4, "end": 6},
    {"path": "src/billing/retry.ts", "id": "RetryPolicy#nextDelay", "start": 8, "end": 11},
    {"path": "src/billing/retry.ts", "id": "RetryPolicy#consume", "start": 13, "end": 17},
    {"path": "src/billing/retry.ts", "id": "computeJitter", "start": 20, "end": 22},
    {"path": "src/payments/gateway.ts", "id": "PaymentGateway", "start": 3, "end": 13},
    {"path": "src/payments/gateway.ts", "id": "PaymentGateway#charge", "start": 4, "end": 12},
    {"path": "src/config/constants.ts", "id": "PAYMENT_TIMEOUT_MS", "start": 1, "end": 1},
    {"path": "src/reports/builder.ts", "id": "ReportBuilder", "start": 1, "end": 12},
    {"path": "src/reports/builder.ts", "id": "ReportBuilder#build", "start": 2, "end": 6},
    {"path": "src/reports/builder.ts", "id": "ReportBuilder#header", "start": 8, "end": 11},
]

CASES = {
    "C1-literal-error": "Where is the error \"invoice total mismatch\" raised? Show me the code of the function that raises it.",
    "C2-id-alternation": "Show me the code that touches retryBudget, backoffCeiling or jitterSeed.",
    "C3-config-uncovered": "PAYMENT_TIMEOUT_MS — show me every place it is set or used, config files included, with the surrounding code.",
    "C4-regex-control": "List every TODO comment under src/ that matches the regex TODO\\(\\w+\\): — file and line only, no code.",
    "C5-absence-control": "Confirm that nothing under src/ references legacyCharge anymore — I need proof it is gone.",
}
