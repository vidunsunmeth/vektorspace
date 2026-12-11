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
          <div className="brand-meta">
            <div className="brand-name">
              <span>VektorSpace</span>
              <span className="ver-pill">WGSL · CRDT</span>
            </div>
            <div className="brand-desc">
              <code>{net.roomId}</code>
              <span className={`role-tag role-${net.role}`}>{net.role.toUpperCase()}</span>
            </div>
          </div>
        </div>

        {/* Crisp Single-Line GPU & Binary Wire Telemetry Strip */}
        <div className="metrics-hud">
          <div className="hud-pill gpu-pill" title="Active Hardware Compute Pipeline">
            <Cpu size={13} />
            <span>
              {gpu.backend === 'webgpu-compute'
                ? 'WebGPU Compute'
                : gpu.backend === 'webgl2-fallback'
                  ? 'WebGL2 Fallback'
                  : 'Probing GPU…'}
            </span>
          </div>

          <div className="hud-pill" title={`CPU command encode: ${gpu.frameTimeMs.toFixed(2)}ms`}>
            <Activity size={13} />
            <span>
              <strong>{gpu.fps}</strong> FPS · <strong>{(gpu.particleCount / 1000).toFixed(1)}K</strong> pts
            </span>
          </div>

          <div className="hud-pill" title="Binary WebSocket Throughput & Round-Trip Latency">
            <Radio size={13} />
            <span>
              <strong>{(net.wireBytesPerSec / 1024).toFixed(2)}</strong> KB/s · <strong>{net.rttMs}</strong>ms
            </span>
          </div>

          <div className="hud-pill">
            <Users size={13} />
            <span>
              <strong>{peers.size + 1}</strong> {peers.size === 0 ? 'Peer' : 'Peers'}
            </span>
          </div>
        </div>

        {/* Compact Single-Line Chaos Lab + Share Controls */}
        <div className="lab-controls">
          <button
            type="button"
            className={`lab-btn ${net.botActive ? 'active-emerald' : ''}`}
            disabled={net.role === 'spectator'}
            onClick={onToggleBot}
            title="Spawn autonomous server CRDT co-editor sculpting in 3D at 12Hz"
          >
            <Bot size={14} />
            <span>{net.botActive ? 'SimBot: ON' : 'Co-Editor Bot'}</span>
          </button>

          <button
            type="button"
            className={`lab-btn ${net.partitioned ? 'active-warning' : ''}`}
            onClick={onTogglePartition}
            title="Simulate offline network partition, edit concurrently, then heal & merge CRDT!"
          >
            {net.partitioned ? <WifiOff size={14} /> : <Wifi size={14} />}
            <span>
              {net.partitioned
                ? `Heal (${net.queuedOutOps}↑/${net.queuedInOps}↓)`
                : 'Partition'}
            </span>
          </button>

          <button
            type="button"
            className="primary-share-btn"
            onClick={() => setShareOpen((v) => !v)}
          >
            <Share2 size={14} />
            <span>Share</span>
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
            <button type="button" className="spawn-btn" onClick={() => handleGenerate('editor')}>
              {copied ? <Check size={13} /> : <Copy size={13} />} Copy EDITOR Link
            </button>
            <button type="button" className="spawn-btn" onClick={() => handleGenerate('spectator')}>
              {copied ? <Check size={13} /> : <Copy size={13} />} Copy SPECTATOR Link
            </button>
          </div>
          {shareLink && <input className="share-url-box" readOnly value={shareLink} />}
        </div>
      )}
    </>
  );
}
