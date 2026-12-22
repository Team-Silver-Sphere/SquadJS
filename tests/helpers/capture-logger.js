import Logger from 'core/logger';

// Collects what would be logged at `verboseness` during a test, one string per message, instead of
// printing it. Extra arguments (errors, objects) are added to the message.
export function captureLogger(t, verboseness = 1) {
  const messages = [];
  t.mock.method(Logger, 'verbose', (module, level, message, ...extras) => {
    if (level <= verboseness) messages.push([message, ...extras.map(String)].join(' '));
  });
  return messages;
}
