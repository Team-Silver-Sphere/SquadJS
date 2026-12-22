import Logger from 'core/logger';

// Logger prints a module's messages when its verboseness is at least the message level, and treats
// 0 as "not set" (level 1). -1 silences a module completely, so test output stays readable.
export function silenceLogger(...modules) {
  for (const module of modules) Logger.setVerboseness(module, -1);
}
