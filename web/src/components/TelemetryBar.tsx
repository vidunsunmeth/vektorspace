import type { GpuFrameTelemetry, PeerPresenceState } from '@shared/types/scene.js';
import {
  Activity,
  Bot,
  Check,
  Copy,
  Cpu,
  Radio,
  Share2,
  Shield,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useState } from 'react';
import type { NetworkTelemetry } from '../hooks/useMultiplayerRoom';

interface TelemetryBarProps {
  gpu: GpuFrameTelemetry;
  net: NetworkTelemetry;
  peers: Map<string, PeerPresenceState>;
  onToggleBot: () => void;
  onTogglePartition: () => void;
  onMintShareLink: (role: 'editor' | 'spectator') => Promise<string>;
}

export function TelemetryBar({
  gpu,
  net,
  peers,
  onToggleBot,
  onTogglePartition,
  onMintShareLink,
}: TelemetryBarProps) {
  const [shareOpen, setShareOpen] = useState(false);
  const [shareLink, setShareLink] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const handleGenerate = async (role: 'editor' | 'spectator') => {
    const link = await onMintShareLink(role);
    setShareLink(link);
    await navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <>
      <header className="telemetry-topbar">
        <div className="brand-box">
          <div className="brand-emblem">VS</div>
          <div>
            <div className="brand-name">
              VektorSpace <span className="ver-pill">WGSL · CRDT v1.0</span>
            </div>
            <div className="brand-desc">
              Room <code>{net.roomId}</code> · Role{' '}
              <span className={`role-tag role-${net.role}`}>{net.role.toUpperCase()}</span>
            </div>
          </div>
        </div>

        {/* Live GPU & Binary Wire Protocol Telemetry Strip */}
        <div className="metrics-hud">
          <div className="hud-pill gpu-pill">
            <Cpu size={13} />
            <span>
              {gpu.backend === 'webgpu-compute'
                ? 'WebGPU (@compute 256)'
                : gpu.backend === 'webgl2-fallback'
                  ? 'WebGL2 Fallback'
                  : 'Probing GPU...'}
            </span>
          </div>

          <div className="hud-pill">
            <Activity size={13} />
            <span>
              <strong>{gpu.fps}</strong> FPS ({gpu.frameTimeMs.toFixed(1)}ms) ·{' '}
              <strong>{(gpu.particleCount / 1000).toFixed(1)}K</strong> particles
            </span>
          </div>

          <div className="hud-pill">
            <Radio size={13} />
            <span>
              Binary Wire: <strong>{(net.wireBytesPerSec / 1024).toFixed(2)} KB/s</strong> · RTT{' '}
              <strong>{net.rttMs}ms</strong>
            </span>
          </div>

          <div className="hud-pill">
            <Users size={13} />
            <span>
              <strong>{peers.size + 1}</strong> Peer{peers.size === 0 ? '' : 's'}
            </span>
          </div>
        </div>

        {/* Distributed Systems Chaos Lab + Capability Link Controls */}
        <div className="lab-controls">
          <button
            type="button"
            className={`lab-btn ${net.botActive ? 'active-emerald' : ''}`}
            disabled={net.role === 'spectator'}
            onClick={onToggleBot}
            title="Spawn autonomous server CRDT co-editor sculpting in 3D at 12Hz"
          >
            <Bot size={14} />
            {net.botActive ? 'SimBot Co-Editor: ON' : 'Spawn Co-Editor Bot'}
          </button>

          <button
            type="button"
            className={`lab-btn ${net.partitioned ? 'active-warning' : ''}`}
            onClick={onTogglePartition}
            title="Simulate offline network partition, edit concurrently, then heal & merge CRDT!"
          >
            {net.partitioned ? <WifiOff size={14} /> : <Wifi size={14} />}
            {net.partitioned
              ? `Partitioned (${net.queuedOutOps} out / ${net.queuedInOps} in) — Click to Heal`
              : 'Simulate Partition'}
          </button>

          <button
            type="button"
            className="primary-share-btn"
            onClick={() => setShareOpen((v) => !v)}
          >
            <Share2 size={14} /> Share Room
          </button>
        </div>
      </header>

      {net.lastError && <div className="protocol-error-banner">{net.lastError}</div>}

      {shareOpen && (
        <div className="share-popover">
          <h4>
            <Shield size={14} /> Mint HMAC-SHA256 Signed Capability Link
          </h4>
          <p>
            Open a link in a second browser tab to test real-time 3D cursor beacons and binary CRDT
            convergence, or test read-only <code>SPECTATOR</code> RBAC enforcement:
          </p>
          <div className="share-btn-row">
            <button
              type="button"
              className="spawn-btn"
              onClick={() => handleGenerate('editor')}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />} Copy EDITOR Link
            </button>
            <button
              type="button"
              className="spawn-btn"
              onClick={() => handleGenerate('spectator')}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />} Copy SPECTATOR Link (Read-Only)
            </button>
          </div>
          {shareLink && <input className="share-url-box" readOnly value={shareLink} />}
        </div>
      )}
    </>
  );
}
