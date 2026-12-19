import React from 'react';
import { Wrench } from 'lucide-react';
import { usePlayerStore } from '../../store/index';
import { AI_TOOL_FEATURES, AI_TOOL_FEATURE_LABELS, type AiToolFeature, type AiToolInfo, type AiToolSelection } from '../../../shared/aiTools';

const TOUCHES_NOTE: Record<AiToolInfo['touches'], string> = {
  library: 'Reads your library only.',
  musicbrainz: 'Aurora asks MusicBrainz, one request a second.',
  listening: "Sends the listener's own plays and loved songs to the AI provider.",
};

function ToolSwitch({ feature, tool, on, disabled, onToggle }: {
  feature: AiToolFeature; tool: AiToolInfo; on: boolean; disabled: boolean;
  onToggle: (feature: AiToolFeature, name: string, on: boolean) => void;
}) {
  const id = `ai-tool-${feature}-${tool.name}`;
  return (
    <div className="library-toggle-row">
      <div>
        <h5 id={`${id}-label`}>{tool.label}</h5>
        <p id={`${id}-description`}>{tool.summary} {TOUCHES_NOTE[tool.touches]}</p>
      </div>
      <button
        type="button" role="switch" aria-checked={on}
        aria-labelledby={`${id}-label`} aria-describedby={`${id}-description`}
        disabled={disabled}
        className="account-switch after:absolute after:-inset-2 disabled:opacity-50"
        data-state={on ? 'on' : 'off'}
        onClick={() => onToggle(feature, tool.name, !on)}
      >
        <span aria-hidden="true" className="account-switch__thumb" />
      </button>
    </div>
  );
}

/**
 * Settings → GenAI: which tools each AI feature may ask Aurora to run
 * (system setting `aiTools`, #324). Only features with tools are listed.
 */
export function AiToolSettings() {
  const catalog = usePlayerStore(state => state.aiToolCatalog);
  const selection = usePlayerStore(state => state.aiTools);
  const toolSupport = usePlayerStore(state => state.llmToolSupport);
  const features = AI_TOOL_FEATURES.filter(feature => (catalog?.[feature]?.length ?? 0) > 0);
  if (!catalog || !selection || features.length === 0) return null;

  const toggle = async (feature: AiToolFeature, name: string, on: boolean) => {
    const current = selection[feature] ?? [];
    const order = catalog[feature].map(tool => tool.name);
    const next = on ? order.filter(tool => tool === name || current.includes(tool)) : current.filter(tool => tool !== name);
    const previous = selection;
    const updated: AiToolSelection = { ...selection, [feature]: next };
    usePlayerStore.setState({ aiTools: updated });
    try {
      await usePlayerStore.getState().saveSettings();
    } catch (error) {
      usePlayerStore.setState({ aiTools: previous });
      usePlayerStore.getState().addToast(error instanceof Error ? error.message : 'Could not save settings', 'error');
    }
  };

  const unsupported = toolSupport === 'unsupported';
  return (
    // One card: its title inside, each feature's tools as plain rows (no cards in cards).
    <section className="library-panel mb-8" aria-labelledby="ai-tools-title">
      <div className="library-panel__header">
        <div className="library-panel__title">
          <Wrench size={17} aria-hidden="true" />
          <h4 id="ai-tools-title">Tools the AI may use</h4>
        </div>
        <p>
          {unsupported
            ? "This model doesn't call tools, so the AI features ask it without them. Choose another model to use them."
            : 'Lookups Aurora runs for the AI while it works, so it answers from facts rather than from memory.'}
        </p>
      </div>
      {features.map(feature => (
        <div key={feature}>
          <h5 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">{AI_TOOL_FEATURE_LABELS[feature]}</h5>
          {catalog[feature].map(tool => (
            <ToolSwitch
              key={tool.name}
              feature={feature}
              tool={tool}
              on={(selection[feature] ?? []).includes(tool.name)}
              disabled={unsupported}
              onToggle={toggle}
            />
          ))}
        </div>
      ))}
    </section>
  );
}
