import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  CircleAlert,
  CircleHelp,
  EyeOff,
  KeyRound,
  LockKeyhole,
  MonitorCog,
  Moon,
  Palette,
  ServerCog,
  Sun,
  Trash2,
} from 'lucide-react';
import type { LLMHealth } from '../lib/llm';
import type { Theme } from '../lib/preferences';
import './SettingsPage.css';

const themeOptions: ReadonlyArray<{ value: Theme; label: string; description: string }> = [
  { value: 'blue-gray', label: '蓝灰', description: '沉静蓝与浅灰白' },
  { value: 'pine', label: '松林', description: '柔和绿与暖纸白' },
  { value: 'gray-white', label: '灰白', description: '中性灰与纯净白' },
  { value: 'dark-blue-gray', label: '深色蓝灰', description: '深蓝灰与柔和亮色' },
];

export interface SettingsPageProps {
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  llm: LLMHealth;
  hasSessionKey: boolean;
  onSaveSessionKey: (key: string) => void;
  onClearSessionKey: () => void;
  credentialsLocked?: boolean;
}

export function SettingsPage({
  theme,
  onThemeChange,
  llm,
  hasSessionKey,
  onSaveSessionKey,
  onClearSessionKey,
  credentialsLocked = false,
}: SettingsPageProps) {
  const [sessionKeyDraft, setSessionKeyDraft] = useState('');
  const [keyNotice, setKeyNotice] = useState('');

  const saveSessionKey = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (credentialsLocked) {
      setKeyNotice('当前任务进行中，结束后可更换密钥。');
      return;
    }
    const key = sessionKeyDraft.trim();
    if (!key) {
      setKeyNotice('请输入模型服务密钥。');
      return;
    }
    try {
      onSaveSessionKey(key);
      setSessionKeyDraft('');
      setKeyNotice('密钥已提交。保存后会检查连接，连接验证可能发送最小模型请求并产生用量。');
    } catch (error) {
      setKeyNotice(error instanceof Error ? error.message : '密钥保存失败，请稍后重试。');
    }
  };

  const clearSessionKey = () => {
    if (credentialsLocked) {
      setKeyNotice('当前任务进行中，结束后可更换密钥。');
      return;
    }
    try {
      onClearSessionKey();
      setSessionKeyDraft('');
      setKeyNotice('当前会话密钥已移除。');
    } catch (error) {
      setKeyNotice(error instanceof Error ? error.message : '密钥移除失败，请稍后重试。');
    }
  };

  const statusLabel = llm.ready ? '已连接' : llm.error === '正在检查模型代理。' ? '检查中' : '未连接';

  return (
    <div className={`settings-page settings-theme-${theme}`}>
      <header className="settings-hero">
        <div className="settings-hero-mark" aria-hidden="true"><MonitorCog size={21} strokeWidth={1.7} /></div>
        <div className="settings-hero-copy">
          <span className="settings-eyebrow">PREFERENCES &amp; CONNECTIONS</span>
          <h1>设置</h1>
          <p>管理外观偏好与当前会话中的模型服务连接信息。</p>
        </div>
      </header>

      <div className="settings-layout">
        <div className="settings-main-column">
          <section className="settings-card" aria-labelledby="settings-appearance-title">
            <div className="settings-card-heading">
              <span className="settings-card-icon" aria-hidden="true"><Palette size={17} /></span>
              <div>
                <h2 id="settings-appearance-title">外观</h2>
                <p>选择研究工作区的颜色主题。</p>
              </div>
            </div>
            <div className="settings-theme-options" role="group" aria-labelledby="settings-theme-label">
              <span id="settings-theme-label" className="settings-field-label">主题配色</span>
              <div className="settings-theme-choice-row">
                {themeOptions.map((option) => (
                  <button
                    key={option.value}
                    className={`settings-theme-choice ${theme === option.value ? 'is-selected' : ''}`}
                    type="button"
                    aria-pressed={theme === option.value}
                    aria-labelledby={`settings-theme-${option.value}-name`}
                    aria-describedby={`settings-theme-${option.value}-description`}
                    onClick={() => onThemeChange(option.value)}
                  >
                    <span className={`settings-theme-swatch settings-swatch-${option.value}`} aria-hidden="true"><i /><i /><i /></span>
                    <span className="settings-theme-choice-copy">
                      <strong id={`settings-theme-${option.value}-name`}>{option.label}</strong>
                      <small id={`settings-theme-${option.value}-description`}>{option.description}</small>
                    </span>
                    <span className="settings-theme-check" aria-hidden="true">{theme === option.value && <Check size={13} />}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="settings-card" aria-labelledby="settings-account-title">
            <div className="settings-card-heading">
              <span className="settings-card-icon settings-icon-muted" aria-hidden="true"><LockKeyhole size={17} /></span>
              <div>
                <h2 id="settings-account-title">账户与登录</h2>
                <p>登录能力暂未开放。</p>
              </div>
              <span className="settings-coming-soon">暂未开放</span>
            </div>
            <div className="settings-placeholder" role="note">
              <CircleHelp size={16} aria-hidden="true" />
              <p>目前无需登录即可使用本地研究工作区。账户、跨设备同步与个人资料管理尚未提供。</p>
            </div>
          </section>

          <section className="settings-card settings-llm-card" aria-labelledby="settings-llm-title">
            <div className="settings-card-heading">
              <span className="settings-card-icon" aria-hidden="true"><ServerCog size={17} /></span>
              <div>
                <h2 id="settings-llm-title">模型服务</h2>
                <p>连接状态和当前实际返回的模型来源。</p>
              </div>
              <span className={`settings-connection-badge ${llm.ready ? 'is-connected' : 'is-disconnected'}`}>
                <i aria-hidden="true" />{statusLabel}
              </span>
            </div>

            <dl className="settings-llm-details">
              <div>
                <dt>连接状态</dt>
                <dd>{llm.ready ? <><CheckCircle2 size={14} aria-hidden="true" />模型代理可用</> : <><CircleAlert size={14} aria-hidden="true" />{llm.error || '模型代理当前未就绪'}</>}</dd>
              </div>
              <div>
                <dt>本次来源模式</dt>
                <dd>{llm.mode === 'llm' ? 'LLM 模型服务' : '本地规则'}</dd>
              </div>
              <div>
                <dt>模型标识</dt>
                <dd>{llm.model || '代理未提供模型标识'}</dd>
              </div>
              <div>
                <dt>模型凭据</dt>
                <dd>{hasSessionKey ? `当前标签页临时密钥（${llm.ready ? '已连接' : statusLabel === '检查中' ? '验证中' : '未就绪'}）` : '服务端默认配置'}</dd>
              </div>
            </dl>
            <p className="settings-llm-footnote">模型连接信息由应用代理报告。此页面输入的密钥只用于当前模型服务，不会配置 OpenAlex。</p>
          </section>

          <section className="settings-card settings-session-card" aria-labelledby="settings-session-title">
            <div className="settings-card-heading">
              <span className="settings-card-icon settings-icon-clay" aria-hidden="true"><KeyRound size={17} /></span>
              <div>
                <h2 id="settings-session-title">当前会话密钥</h2>
                <p>密钥仅保存在当前标签页会话中。</p>
              </div>
            </div>

            <div className={`settings-key-status ${hasSessionKey ? 'has-key' : ''}`} role="status" aria-live="polite">
              <span className="settings-key-status-icon" aria-hidden="true">{hasSessionKey ? <CheckCircle2 size={15} /> : <EyeOff size={15} />}</span>
              <span><strong>{hasSessionKey ? '当前会话已设置密钥' : '当前会话尚未设置密钥'}</strong><small>{hasSessionKey ? '密钥不会回显，也不会显示在此页面。' : '输入新密钥后可用于当前模型服务。'}</small></span>
            </div>

            {credentialsLocked && <p className="settings-key-locked" id="settings-key-locked" role="status">当前任务进行中，结束后可更换密钥。</p>}
            <form className="settings-key-form" onSubmit={saveSessionKey}>
              <label className="settings-field-label" htmlFor="settings-session-key">{hasSessionKey ? '更换模型服务密钥' : '模型服务密钥'}</label>
              <p className="settings-key-validation-note">保存后会检查连接；连接验证可能发送最小模型请求并产生用量。</p>
              <div className="settings-key-input-row">
                <input
                  id="settings-session-key"
                  name="session-key"
                  type="password"
                  value={sessionKeyDraft}
                  onChange={(event) => { setSessionKeyDraft(event.target.value); setKeyNotice(''); }}
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder={hasSessionKey ? '输入新密钥以更换' : '粘贴模型服务密钥'}
                  disabled={credentialsLocked}
                  aria-describedby={`settings-key-help settings-key-notice${credentialsLocked ? ' settings-key-locked' : ''}`}
                />
                <button className="settings-save-key" type="submit" disabled={credentialsLocked || !sessionKeyDraft.trim()}>{hasSessionKey ? '更换密钥' : '保存密钥'}</button>
              </div>
              <p id="settings-key-help" className="settings-key-help">仅保存在当前标签页会话中，刷新可恢复。浏览器恢复会话时可能保留，请在用完后主动移除。</p>
              <p id="settings-key-notice" className="settings-key-notice" role="status" aria-live="polite">{keyNotice || '\u00a0'}</p>
            </form>

            {hasSessionKey && <button className="settings-remove-key" type="button" disabled={credentialsLocked} onClick={clearSessionKey}><Trash2 size={13} aria-hidden="true" />移除当前会话密钥</button>}
            <div className="settings-billing-note" role="note">
              <Sun size={14} aria-hidden="true" />
              <p><strong>TokenPay 个人计费归属尚未实现。</strong>配置的密钥仅用于当前模型服务，费用归属与扣费记录不会在此页面确认。</p>
            </div>
          </section>
        </div>

        <aside className="settings-side-column" aria-label="数据来源说明">
          <section className="settings-side-note settings-openalex-note">
            <span className="settings-side-icon" aria-hidden="true"><Moon size={15} /></span>
            <div>
              <h2>OpenAlex 检索</h2>
              <p>OpenAlex 使用服务端环境变量中的访问密钥（如已配置），不使用此处输入的密钥。访问配置由服务端管理。</p>
            </div>
          </section>
          <section className="settings-side-note settings-privacy-note">
            <span className="settings-side-icon" aria-hidden="true"><EyeOff size={15} /></span>
            <div>
              <h2>会话内存说明</h2>
              <p>已保存的密钥仅保存在当前标签页会话中，刷新可恢复；浏览器恢复会话时可能保留。离开此页会清除未提交的输入草稿。</p>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
