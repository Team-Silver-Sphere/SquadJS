// Options with such a name or text are never sent, at any depth. Leaving out too much does no harm.
const SECRET_NAME =
  /pass|pwd|secret|token|cred|auth|bearer|cookie|session|jwt|dsn|webhook|key|connection_?string/i;
// addresses with a login, webhooks, Telegram bots, and addresses with a secret as parameter
const SECRET_TEXT =
  /:\/\/[^/\s]*@|webhook|\/\/hooks\.|\/bot\d+:|[?&][^=&?\s]*(pass|pwd|secret|token|cred|auth|bearer|session|jwt|key|sig)[^=&?\s]*=/i;

const isSecret = (key, value) =>
  SECRET_NAME.test(key) || (typeof value === 'string' && SECRET_TEXT.test(value));

/**
 * The part of a plugin's config that is sent to the SquadJS API: the options in its
 * optionsSpecification, without those that are marked with `secret: true` or look like a secret.
 */
export default function publicPluginConfig(plugin) {
  const { name, optionsSpecification } = plugin.constructor;

  const config = {};
  for (const [optionName, value] of Object.entries(plugin.rawOptions ?? {})) {
    const option = optionsSpecification?.[optionName];
    if (optionName === 'enabled' || (option && !option.secret)) config[optionName] = value;
  }

  const json = JSON.stringify(config, (key, value) => (isSecret(key, value) ? undefined : value));
  return { ...JSON.parse(json), plugin: name };
}
