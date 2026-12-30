import React, { useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../../store/index';
import { useLlmConnectionTest } from '../../hooks/useLlmConnectionTest';
import { DependencyBadge, DependencyGroup, DependencyInfoBox } from '../DependencyBadge';
import { AiToolSettings } from './AiToolSettings';
import { ComboboxInput, Dropdown } from '../Dropdown';
import { Sparkles, Palette, ListMusic, Users, Loader2 } from 'lucide-react';
import {
    AI_PROVIDERS, aiProviderInfo, DEFAULT_AI_PROVIDER, isAiProviderId,
    type AiProviderField, type AiProviderId, type AiSettingsView,
} from '../../../shared/aiProviders';
import { SettingsPageHeader } from './SettingsPageHeader';

const SAVE_DELAY_MS = 800;

const PRIVACY: Record<'local' | 'cloud' | 'either', string> = {
    local: 'Runs on your own hardware: prompts stay on your network.',
    cloud: "Prompts, and what Norsona's lookups return, go to this provider's servers.",
    either: 'Local or cloud, by the address: a cloud address sends prompts to that service.',
};

export const GenAiTab: React.FC = () => {
    const aiSettings = usePlayerStore(state => state.aiSettings);
    const llmConnected = usePlayerStore(state => state.llmConnected);
    const llmToolSupport = usePlayerStore(state => state.llmToolSupport);
    /** Why the model took no tools in this visit's Test Connection (the AI server's message, or that it answered in text). */
    const [toolsReason, setToolsReason] = useState<string | null>(null);
    const setLlmConnected = usePlayerStore(state => state.setLlmConnected);
    const getAuthHeader = usePlayerStore(state => state.getAuthHeader);
    const addToast = usePlayerStore(state => state.addToast);

    const [provider, setProvider] = useState<AiProviderId>(aiSettings?.provider ?? DEFAULT_AI_PROVIDER);
    // Text fields as shown; secrets only as typed (the server never sends them back).
    const [values, setValues] = useState<Record<string, string>>(aiSettings?.values ?? {});
    const [secrets, setSecrets] = useState<Record<string, string>>({});
    const loaded = useRef(Boolean(aiSettings));
    const pending = useRef<Record<string, string | null>>({});
    const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // The view arrives with the settings: take it once, then the form leads.
    useEffect(() => {
        if (loaded.current || !aiSettings) return;
        loaded.current = true;
        setProvider(aiSettings.provider);
        setValues(aiSettings.values);
    }, [aiSettings]);

    const info = aiProviderInfo(provider);
    const modelField = info.fields.find(field => field.role === 'model')!;
    const modelName = values[modelField.setting] || '';
    const saved = new Set(aiSettings?.secretsSet ?? []);
    const fromEnvironment = new Set(aiSettings?.fromEnvironment ?? []);

    const {
        connectionStatus,
        connectionMessage,
        availableModels,
        testLlmConnection,
        listModels,
        modelsLoading,
        resetConnectionTest,
    } = useLlmConnectionTest({
        getAuthHeader,
        onToolSupport: (tools, reason) => {
            setToolsReason(reason);
            usePlayerStore.setState({ llmToolSupport: tools });
        },
    });

    /** The server's view after a save: which secrets are saved, whether AI features can run. */
    const refreshView = async () => {
        const res = await fetch('/api/settings/ai', { headers: getAuthHeader() });
        if (!res.ok) return;
        const data = await res.json() as { aiSettings: AiSettingsView; aiConfigured: boolean; llmToolSupport: 'supported' | 'unsupported' | 'untested' };
        usePlayerStore.setState({ aiSettings: data.aiSettings, aiConfigured: data.aiConfigured, llmToolSupport: data.llmToolSupport });
    };

    const save = async (patch: Record<string, string | null>, then?: () => void) => {
        try {
            const res = await fetch('/api/settings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
                body: JSON.stringify(patch),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'Could not save the AI settings');
            }
            // Saved secrets leave the form: the field now says they are saved.
            setSecrets(current => Object.fromEntries(Object.entries(current).filter(([key]) => !Object.hasOwn(patch, key))));
            await refreshView();
            then?.();
        } catch (error) {
            addToast(error instanceof Error ? error.message : 'Could not save the AI settings', 'error');
        }
    };

    /** Saves what changed a moment after typing stops, then lists the models of what is saved. */
    const queueSave = (patch: Record<string, string | null>) => {
        Object.assign(pending.current, patch);
        setLlmConnected(false);
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => {
            const toSave = pending.current;
            pending.current = {};
            void save(toSave, () => { void testLlmConnection({ provider, values: {}, listOnly: true }); });
        }, SAVE_DELAY_MS);
    };

    useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

    const chooseProvider = (next: string) => {
        if (!isAiProviderId(next) || next === provider) return;
        if (saveTimer.current) clearTimeout(saveTimer.current);
        const unsaved = pending.current;
        pending.current = {};
        setProvider(next);
        setSecrets({});
        resetConnectionTest();
        setLlmConnected(false);
        void save({ ...unsaved, llmProvider: next }, () => { void testLlmConnection({ provider: next, values: {}, listOnly: true }); });
    };

    /** Opening the model field lists the models, saving any change still waiting first. */
    const loadModels = () => {
        if (!info.modelDiscovery || availableModels.length > 0) return;
        if (saveTimer.current) {
            clearTimeout(saveTimer.current);
            saveTimer.current = null;
            const toSave = pending.current;
            pending.current = {};
            void save(toSave, () => { void listModels(provider); });
            return;
        }
        void listModels(provider);
    };

    const changeText = (field: AiProviderField, value: string) => {
        setValues(current => ({ ...current, [field.setting]: value }));
        queueSave({ [field.setting]: value });
    };

    const changeSecret = (field: AiProviderField, value: string) => {
        setSecrets(current => ({ ...current, [field.setting]: value }));
        if (value.trim()) queueSave({ [field.setting]: value });
    };

    const removeSecret = (field: AiProviderField) => {
        setSecrets(current => ({ ...current, [field.setting]: '' }));
        void save({ [field.setting]: null });
    };

    const runFullTest = () => {
        const typed: Record<string, string> = {};
        for (const field of info.fields) typed[field.setting] = field.kind === 'text' ? values[field.setting] ?? '' : secrets[field.setting] ?? '';
        void testLlmConnection({ provider, values: typed });
    };

    const isConnected = connectionStatus === 'success' || llmConnected;
    const connectionText = () => {
        if (connectionStatus === 'error') return connectionMessage || 'Not connected';
        if (isConnected) return `${info.label}${modelName ? `: ${modelName}` : ''} connected`;
        return 'Not connected: fill in the fields below and Test Connection';
    };

    const placeholderFor = (field: AiProviderField) => {
        if (field.kind !== 'text') {
            if (saved.has(field.setting)) return 'Saved. Type a new one to replace it';
            if (fromEnvironment.has(field.setting)) return "Set in the server's environment";
        } else if (fromEnvironment.has(field.setting)) {
            return "Set in the server's environment";
        }
        return field.placeholder ?? '';
    };

    const renderField = (field: AiProviderField) => {
        const id = `ai-field-${field.setting}`;
        const help = field.help ? <p className="text-xs text-[var(--color-text-muted)] mt-1">{field.help}</p> : null;
        const label = (
            <label htmlFor={id} className="block text-sm font-medium text-[var(--color-text-primary)] mb-1">
                {field.label}{!field.required && field.kind !== 'text' && <span className="text-[var(--color-text-muted)] font-normal"> (optional)</span>}
            </label>
        );
        if (field.role === 'model') {
            return (
                <div key={field.setting}>
                    {label}
                    <ComboboxInput
                        id={id}
                        value={values[field.setting] ?? ''}
                        onChange={(value) => changeText(field, value)}
                        suggestions={availableModels}
                        onFocus={loadModels}
                        busy={modelsLoading}
                        placeholder={placeholderFor(field)}
                    />
                    {!info.modelDiscovery && <p className="text-xs text-[var(--color-text-muted)] mt-1">{info.label} doesn't list its models here: type the {field.label.toLowerCase()}.</p>}
                    {help}
                </div>
            );
        }
        if (field.kind === 'text') {
            return (
                <div key={field.setting}>
                    {label}
                    <input id={id} type="text" className="ai-field-input" value={values[field.setting] ?? ''} onChange={(e) => changeText(field, e.target.value)} placeholder={placeholderFor(field)} autoComplete="off" />
                    {help}
                </div>
            );
        }
        const removable = saved.has(field.setting);
        const remove = removable && (
            <button type="button" className="ai-field-inline-action" onClick={() => removeSecret(field)} aria-label={`Remove the saved ${field.label}`}>Remove</button>
        );
        return (
            <div key={field.setting}>
                {label}
                <div className={`ai-secret-field ${removable ? 'ai-secret-field--action' : ''}`}>
                    {field.kind === 'secret-multiline' ? (
                        <textarea id={id} className="ai-field-input font-mono text-xs" rows={4} value={secrets[field.setting] ?? ''} onChange={(e) => changeSecret(field, e.target.value)} placeholder={placeholderFor(field)} spellCheck={false} autoComplete="off" />
                    ) : (
                        <input id={id} type="password" className="ai-field-input" value={secrets[field.setting] ?? ''} onChange={(e) => changeSecret(field, e.target.value)} placeholder={placeholderFor(field)} autoComplete="new-password" />
                    )}
                    {remove}
                </div>
                {help}
            </div>
        );
    };

    return (
        <div className="settings-section mb-8">
            <SettingsPageHeader eyebrow="GenAI" title="AI Provider" description="Norsona asks the AI you choose here for Hub playlists, custom playlists and suggestions in Library entities. Only this provider is ever asked." />

            <div className="mb-6">
                <DependencyGroup title="Connection Status">
                    <DependencyBadge
                        label="AI provider"
                        status={isConnected ? 'available' : connectionStatus === 'testing' ? 'partial' : 'unavailable'}
                        message={connectionText()}
                    />
                    <DependencyBadge
                        label="Tool calling"
                        status={llmToolSupport === 'supported' ? 'available' : llmToolSupport === 'unsupported' ? 'unavailable' : 'partial'}
                        message={llmToolSupport === 'supported'
                            ? `${modelName || 'The model'} can look things up for Norsona`
                            : llmToolSupport === 'unsupported'
                                ? `${modelName || 'This model'} doesn't call tools: AI features ask it without lookups${toolsReason ? `. ${toolsReason}` : ''}`
                                : 'Test Connection to find out whether this model can call tools'}
                    />
                </DependencyGroup>
            </div>

            <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                    <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
                    <span className="text-sm font-medium text-[var(--color-text-primary)]">Features that use the AI</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <DependencyInfoBox
                        title="Hub Playlist Generation"
                        description="Contextual playlists based on time of day and listening history"
                        icon={<Palette size={16} />}
                    />
                    <DependencyInfoBox
                        title="Custom Playlists"
                        description="Playlists from a request like 'moody acoustic songs for studying'"
                        icon={<ListMusic size={16} />}
                    />
                    <DependencyInfoBox
                        title="Analyze with AI"
                        description="Suggestions for the open questions in Library entities, with MusicBrainz lookups when the model can call tools"
                        icon={<Users size={16} />}
                    />
                </div>
            </div>

            <div className="bg-[var(--color-surface)] rounded-2xl p-5 mb-8">
                <div className="flex flex-col gap-4">
                    <div>
                        <label htmlFor="ai-provider" className="block text-sm font-medium text-[var(--color-text-primary)] mb-1">Provider</label>
                        <Dropdown
                            id="ai-provider"
                            value={provider}
                            onChange={chooseProvider}
                            options={AI_PROVIDERS.map(option => ({ value: option.id, label: option.label }))}
                        />
                        <p className="text-xs text-[var(--color-text-muted)] mt-1">{info.description} {PRIVACY[info.privacy]}</p>
                    </div>
                    {info.fields.map(renderField)}
                    <div className="flex items-center gap-4 mt-2">
                        <button
                            type="button"
                            onClick={runFullTest}
                            disabled={connectionStatus === 'testing'}
                            aria-busy={connectionStatus === 'testing'}
                            className="btn btn-ghost disabled:opacity-50"
                        >
                            {connectionStatus === 'testing' && <Loader2 size={16} className="animate-spin" aria-hidden />}
                            Test Connection
                        </button>
                        {connectionStatus === 'success' && (
                            <span className="text-green-500 font-semibold text-sm">✓ {connectionMessage}</span>
                        )}
                        {connectionStatus === 'error' && (
                            <span className="text-red-500 font-semibold text-sm">✗ {connectionMessage}</span>
                        )}
                    </div>
                </div>
            </div>

            <AiToolSettings />
        </div>
    );
};
