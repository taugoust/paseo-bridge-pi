// Copied from pi-agent-extensions shared/redact-command.ts (branch ux/terminal-pi-messages).
/**
 * Hide secret-looking arguments in a command line before it leaves Pi, for example in an approval
 * subject sent to AgentSH or a classifier. The command stays recognisable; only values go.
 */
const SECRET_WORD = String.raw`(?:pass(?:word|wd)?|token|secret|api[-_]?key|auth|credentials?)`;
const SECRET_NAME = String.raw`[A-Za-z0-9_]*${SECRET_WORD}[A-Za-z0-9_]*`;
const SECRET_OPTION = String.raw`--?(?:[A-Za-z0-9-]*-)?${SECRET_WORD}`;
const TOKEN_FORMATS = [
  String.raw`gh[pousr]_[A-Za-z0-9]{16,}`,
  String.raw`github_pat_[A-Za-z0-9_]{20,}`,
  String.raw`glpat-[A-Za-z0-9_-]{16,}`,
  String.raw`sk-[A-Za-z0-9_-]{16,}`,
  String.raw`xox[abprs]-[A-Za-z0-9-]{10,}`,
  String.raw`AKIA[0-9A-Z]{16}`,
  // base64 of "x-access-token:", the start of a GitHub basic auth credential
  String.raw`eC1hY2Nlc3MtdG9rZW46[A-Za-z0-9+/]+`,
];

const RULES: Array<[RegExp, string]> = [
  // scheme://user:password@host and scheme://token@host
  [/([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+@/gi, "$1***@"],
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]{20,}@/gi, "$1***@"],
  // --password=value, --token value, -p<value> as mysql takes it
  [new RegExp(`(^|\\s)(${SECRET_OPTION})=\\S+`, "gi"), "$1$2=***"],
  [new RegExp(`(^|\\s)(${SECRET_OPTION})\\s+(?!-)\\S+`, "gi"), "$1$2 ***"],
  [/(^|\s)-p(?=\S)\S+/g, "$1-p***"],
  // NAME_TOKEN=value environment assignments and key=value pairs
  [new RegExp(`(^|[\\s"'])(${SECRET_NAME})=\\S+`, "gi"), "$1$2=***"],
  // Authorization headers, with or without a scheme, and well-known token formats
  [/(\b(?:proxy-)?authorization:\s*(?:(?:bearer|basic|token)\s*)?)[^\s"',;]+/gi, "$1***"],
  // A digit tells a credential from prose such as "Basic authentication"
  [/\b(Bearer|Basic|token)\s+(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***"],
  [new RegExp(String.raw`\b(?:${TOKEN_FORMATS.join("|")})\b`, "g"), "***"],
];

// pi-agent-extensions publishes its redaction here when it runs in the same Pi. It also masks the
// user's exact forge token values, which this copy can't know.
type RedactHook = { redact(text: string): string };

function paeRedact(text: string): string {
  const hook = (globalThis as { __paeRedactV1?: RedactHook }).__paeRedactV1;
  try {
    return typeof hook?.redact === "function" ? hook.redact(text) : text;
  } catch {
    return text;
  }
}

export function redactCommandLine(text: string): string {
  let result = paeRedact(text);
  for (const [pattern, replacement] of RULES) result = result.replace(pattern, replacement);
  return result;
}

const SECRET_FLAG = new RegExp(`^${SECRET_OPTION}$`, "i");

/** Hide secrets in an argv list, including the value after a separate `--token` argument. */
export function redactArgs(args: readonly string[]): string[] {
  return args.map((arg, index) =>
    index > 0 && SECRET_FLAG.test(args[index - 1]!) && !arg.startsWith("-")
      ? "***"
      : redactCommandLine(arg),
  );
}

/** Hide secrets in every string of a JSON-like value. String arrays are read as argv lists. */
export function redactStrings<T>(value: T): T {
  if (typeof value === "string") return redactCommandLine(value) as T;
  if (Array.isArray(value))
    return (
      value.every((item) => typeof item === "string") ? redactArgs(value) : value.map(redactStrings)
    ) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactStrings(item)]),
    ) as T;
  return value;
}
