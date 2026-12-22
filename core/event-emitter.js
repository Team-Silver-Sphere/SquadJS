import NodeEventEmitter from 'events';

import Logger from './logger.js';

/**
 * An EventEmitter whose listeners cannot break each other or end the process. Most listeners belong
 * to plugins. With the Node.js EventEmitter, a listener that throws stops the listeners after it,
 * and an async listener that rejects becomes an unhandled rejection, which ends the process. Here
 * both are logged with the event name and the stack, and the other listeners still get the event.
 */
export default class EventEmitter extends NodeEventEmitter {
  emit(event, ...args) {
    // Keep the special meaning of 'error': without a listener, it throws.
    if (event === 'error') return super.emit(event, ...args);

    const logError = (err) =>
      Logger.verbose(
        this.constructor.name,
        1,
        `A listener for ${String(event)} failed: ${err?.stack ?? err}`
      );

    const listeners = this.rawListeners(event);
    for (const listener of listeners) {
      try {
        const result = listener.apply(this, args);
        if (typeof result?.then === 'function') result.then(undefined, logError);
      } catch (err) {
        logError(err);
      }
    }
    return listeners.length > 0;
  }
}
