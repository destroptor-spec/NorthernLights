import { useState } from 'react';

type ConnectionStatus = 'idle' | 'testing' | 'success' | 'error';
export type ToolSupport = 'supported' | 'unsupported' | 'untested';

interface UseLlmConnectionTestOptions {
  getAuthHeader: () => Record<string, string>;
  onModelsReceived?: (models: string[]) => void;
  /** After a full test (with a model): whether the model takes tools. */
  onToolSupport?: (tools: ToolSupport) => void;
}

/**
 * Settings → GenAI's connection test. Without a model it lists the models;
 * with one (Test Connection) it also asks one short question and tries one
 * tool call (POST /api/health/llm).
 */
export const useLlmConnectionTest = ({ getAuthHeader, onModelsReceived, onToolSupport }: UseLlmConnectionTestOptions) => {
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('idle');
  const [connectionMessage, setConnectionMessage] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [showModelDropdown, setShowModelDropdown] = useState(false);

  const testLlmConnection = async (llmBaseUrl: string, llmApiKey: string, llmModelName?: string) => {
    setConnectionStatus('testing');
    setConnectionMessage('');
    setAvailableModels([]);
    try {
      const authHeaders = getAuthHeader();
      const res = await fetch('/api/health/llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ llmBaseUrl, llmApiKey, ...(llmModelName ? { llmModelName } : {}) })
      });
      const data = await res.json();
      if (res.ok && data.status === 'ok') {
        setConnectionStatus('success');
        setConnectionMessage('Connection OK');
        if (data.models && data.models.length > 0) {
          setAvailableModels(data.models);
          onModelsReceived?.(data.models);
        }
        if (data.tools === 'supported' || data.tools === 'unsupported') onToolSupport?.(data.tools);
      } else {
        setConnectionStatus('error');
        setConnectionMessage(data.error || 'Connection failed');
      }
    } catch (err: any) {
      setConnectionStatus('error');
      setConnectionMessage(err.message || 'Network error');
    }
  };

  return {
    connectionStatus,
    connectionMessage,
    availableModels,
    showModelDropdown,
    setShowModelDropdown,
    testLlmConnection,
  };
};
