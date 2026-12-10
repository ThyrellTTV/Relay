export const CONTEXT_LIMIT = 150_000;

export function claudeContextTokens(usage) {
  if (!Number.isFinite(usage?.input_tokens) || usage.input_tokens < 0) return null;
  const counts = [usage.input_tokens, usage.cache_creation_input_tokens ?? 0, usage.cache_read_input_tokens ?? 0, usage.output_tokens ?? 0];
  return counts.every(count => Number.isFinite(count) && count >= 0)
    ? counts.reduce((total, count) => total + count, 0)
    : null;
}

function excerpt(text, limit) {
  return text.length <= limit ? text : text.slice(0, limit - 14) + '\n[Excerpt cut]';
}

export function contextHandover(session) {
  const messages = session.messages.filter(message => message.text && (
    ['user', 'assistant', 'handoff'].includes(message.role) ||
    ['blocked', 'checkpoint_passed'].includes(message.progress?.kind)
  ));
  const assignment = session.contextAssignment || excerpt(messages.find(message => message.role === 'user')?.text || session.title, 5000);
  const request = messages.findLast(message => message.role === 'user');
  const recent = messages.slice(-12).map(message => {
    const text = excerpt(message.text, 1200);
    const evidence = message.progress?.evidence;
    return `${message.role}: ${text}${evidence ? `\nReported evidence: ${excerpt(evidence, 400)}` : ''}`;
  });
  return {
    assignment,
    text: [
      'Relay context handover. The same specialist, account, model selection and working folder continue here.',
      'Use the previous conversation excerpts as context and verify changes and reported checks. Continue any unfinished assignment within the existing scope. If it is already complete or awaiting user input, wait for the user.',
      `Original assignment:\n${assignment}`,
      request ? `Latest request:\n${excerpt(request.text, 5000)}` : '',
      `Recent conversation and reported evidence:\n${recent.join('\n\n')}`
    ].filter(Boolean).join('\n\n')
  };
}
