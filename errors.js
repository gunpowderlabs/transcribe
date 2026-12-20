export function failure(reason, message, details = {}) {
  return Object.assign(new Error(message), { reason, ...details });
}

export function command(argv) {
  const quoted = argv.map(value => /^[a-zA-Z0-9_./-]+$/.test(value)
    ? value : "'" + value.replaceAll("'", "'\\''") + "'");
  return { command: quoted.join(' '), argv };
}

export function problem(error, beforeWork = false) {
  const { requestId, retryAfter, status, retryable = false, usage = false } = error;
  const reason = error.reason ?? (error instanceof SyntaxError ? 'invalid_json'
    : status === 401 || status === 403 ? 'authentication_failed'
    : status ? 'gateway_rejected' : error.syscall ? 'file_error' : 'operation_failed');
  const message = error instanceof SyntaxError ? 'Invalid JSON. Check the saved response or checkpoint.' : error.message;
  return {
    status: beforeWork && reason !== 'canceled' ? 'action_required' : 'error', reason, message, retryable,
    next: error.next ?? (usage ? [command(['transcribe', '--help'])] : []),
    requestId, retryAfter,
    data: { httpStatus: status, remote: error.remote ?? (reason === 'unknown_outcome' ? 'unknown' : undefined),
      completedParts: error.completedParts },
  };
}

export function failedRow(row, error) {
  const detail = problem(error);
  return { ...row, action: 'failed', error: detail.message, problem: detail };
}
