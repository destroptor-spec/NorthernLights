import { useRef, useState } from 'react';
import type { AiProviderId } from '../../shared/aiProviders';

type ConnectionStatus = 'idle' | 'testing' | 'success' | 'error';
export type ToolSupport = 'supported' | 'unsupported' | 'untested';

interface UseLlmConnectionTestOptions {
  getAuthHeader: () => Record<string, string>;
  onModelsReceived?: (models: string[]) => void;
  /** After a full test (with a model): whether the model takes tools, and why not when it doesn't. */
  onToolSupport?: (tools: ToolSupport, reason: string | null) => void;
}

export interface ConnectionTestRequest {
  provider: AiProviderId;
  /** Fields as typed, by setting name; a secret left blank is the saved one. */
  values: Record<string, string>;
  /** Only list the models (no question asked). */
  listOnly?: boolean;
}

/**
 * Settings → GenAI's connection test (POST /api/health/llm). With listOnly
 * it lists the models; otherwise, with a model, it also asks one short
 * question and tries one tool call.
 */
export const useLlmConnectionTest = ({ getAuthHeader, onModelsReceived, onToolSupport }: UseLlmConnectionTestOptions) => {
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('idle');
  const [connectionMessage, setConnectionMessage] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [showModelDropdown, setShowModelDropdown] = useState(false);

  const testLlmConnection = async (request: ConnectionTestRequest) => {
    setConnectionStatus('testing');
    setConnectionMessage('');
    try {
      const res = await fetch('/api/health/llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
        body: JSON.stringify(request),
      });
      const data = await res.json();
      if (res.ok && data.status === 'ok') {
        setConnectionStatus('success');
        setConnectionMessage(data.generation === 'ok' ? 'Connection OK' : 'Reached the provider');
        const models: string[] = Array.isArray(data.models) ? data.models : [];
        setAvailableModels(models);
        if (models.length > 0) onModelsReceived?.(models);
        if (data.tools === 'supported' || data.tools === 'unsupported') onToolSupport?.(data.tools, typeof data.toolsReason === 'string' ? data.toolsReason : null);
      } else {
        setConnectionStatus('error');
        setConnectionMessage(data.error || 'Connection failed');
      }
    } catch (err: any) {
      setConnectionStatus('error');
      setConnectionMessage(err.message || 'Network error');
    }
  };

  // One list request at a time; a reset forgets a list still on its way.
  const listing = useRef<{ provider: AiProviderId } | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);

  /**
   * Lists the saved provider's models (listOnly, the saved settings) without
   * touching the connection status, unless it fails.
   */
  const listModels = async (provider: AiProviderId) => {
    if (listing.current) return;
    const request = { provider };
    listing.current = request;
    setModelsLoading(true);
    try {
      const res = await fetch('/api/health/llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
        body: JSON.stringify({ provider, values: {}, listOnly: true }),
      });
      const data = await res.json();
      if (listing.current !== request) return;
      if (res.ok && data.status === 'ok') {
        const models: string[] = Array.isArray(data.models) ? data.models : [];
        setAvailableModels(models);
        if (models.length > 0) onModelsReceived?.(models);
      } else {
        setConnectionStatus('error');
        setConnectionMessage(data.error || "Couldn't list the models");
      }
    } catch (err: any) {
      if (listing.current !== request) return;
      setConnectionStatus('error');
      setConnectionMessage(err.message || 'Network error');
    } finally {
      if (listing.current === request) {
        listing.current = null;
        setModelsLoading(false);
      }
    }
  };

  const resetConnectionTest = () => {
    listing.current = null;
    setModelsLoading(false);
    setConnectionStatus('idle');
    setConnectionMessage('');
    setAvailableModels([]);
  };

  return {
    connectionStatus,
    connectionMessage,
    availableModels,
    showModelDropdown,
    setShowModelDropdown,
    testLlmConnection,
    listModels,
    modelsLoading,
    resetConnectionTest,
  };
};
