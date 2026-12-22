import Groq from 'groq-sdk';
import { env } from '../config/env.js';

export const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';

export type AgentClientConfig =
  | { provider: 'deterministic'; model: null; client: null }
  | { provider: 'groq'; model: string; client: Groq };

export function createAgentClient(
  groqApiKey: string | undefined,
  groqModel?: string,
): AgentClientConfig {
  const apiKey = groqApiKey?.trim();
  if (!apiKey) return { provider: 'deterministic', model: null, client: null };

  return {
    provider: 'groq',
    model: groqModel?.trim() || DEFAULT_GROQ_MODEL,
    client: new Groq({ apiKey }),
  };
}

export const agentClient = createAgentClient(env.GROQ_API_KEY, env.GROQ_MODEL);
