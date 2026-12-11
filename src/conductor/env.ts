/**
 * The conductor's environment: billing must go to the owner's API key, so
 * inherited Anthropic and cloud-provider settings (tokens, proxies, Bedrock
 * or Vertex switches) are removed.
 */
export function conductorEnv(key: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (!/^(ANTHROPIC_|CLAUDE_CODE_USE_)/i.test(name)) {
      env[name] = value;
    }
  }
  return { ...env, ELECTRON_RUN_AS_NODE: '1', ANTHROPIC_API_KEY: key };
}
