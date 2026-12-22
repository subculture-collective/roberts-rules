/** Writes one JSON line for an unexpected failure. Error messages can quote request values, so only the name and code are logged. */
export function logFailure(event: string, error: unknown, context: Record<string, string> = {}): void {
  const name = error instanceof Error ? error.name : typeof error;
  const code = typeof (error as { code?: unknown } | null)?.code === 'string' ? (error as { code: string }).code : undefined;
  const at = error instanceof Error ? error.stack?.split('\n').find((line) => /^\s+at .*(src|dist)\//.test(line))?.trim() : undefined;
  console.error(JSON.stringify({ event, ...context, name, ...(code ? { code } : {}), ...(at ? { at } : {}) }));
}
