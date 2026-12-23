import { format } from 'node:util';

import Logger from 'core/logger';

// Collects what would be logged at `verboseness` during a test, one string per message, instead of
// printing it. Extra arguments (errors, objects) are added to the message as console.log() shows them.
export function captureLogger(t, verboseness = 1) {
  const messages = [];
  t.mock.method(Logger, 'verbose', (module, level, message, ...extras) => {
    if (level <= verboseness) messages.push(format(message, ...extras));
  });
  return messages;
}
