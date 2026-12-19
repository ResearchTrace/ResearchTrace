import { useEffect, useState } from 'react';
import { accountAmount, pageUsage, changeConnection, hosted, resetHualong } from '../lib/llm';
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
  credentialsLocked?: boolean;
}

export function SettingsPage({
  theme,
  onThemeChange,
  llm,
  credentialsLocked = false,
}: SettingsPageProps) {
  const [usage,setUsage]=useState(pageUsage);
  useEffect(()=>{
    const refresh=()=>setUsage(pageUsage());
    window.addEventListener('researchtrace:usage',refresh);
    return ()=>window.removeEventListener('researchtrace:usage',refresh);
  },[]);
  const [linkHelp, setLinkHelp] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  async function openAccount(event: React.MouseEvent<HTMLAnchorElement>) {
    if (!hosted) return;
    event.preventDefault();
    const url = event.currentTarget.href;
    setLinkUrl(url);
    setLinkHelp('正在请求平台打开链接…');
    try {
      const bridge = (window as Window & {tokendance?: {open: (url:string)=>Promise<boolean>}}).tokendance;
      if (!bridge?.open) throw new Error();
      const shown = await bridge.open(url);
      setLinkHelp(shown ? '' : '请关闭已有弹窗，等待 2 秒后再点击，或复制下方网址。');
    } catch {
      setLinkHelp('平台未能打开链接，请复制下方网址到浏览器访问。');
    }
  }
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  async function change(action: 'connect' | 'disconnect') {
    setPending(true);
    try {
      await changeConnection(action);
      if (action === 'disconnect') setNotice('已断开研迹会话。要撤销密钥，请在平台管理。');
    } catch { setNotice('操作失败，请检查研迹代理和站点来源。'); }
    finally { setPending(false); }
  }
  const statusLabel = llm.ready ? (llm.hualong ? '华龙 AI' : hosted ? '按需授权' : '已授权') : llm.error === '正在检查模型代理。' ? '检查中' : '未连接';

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
                <dd>{llm.ready ? <><CheckCircle2 size={14} aria-hidden="true" />{llm.hualong ? '华龙体验模式' : hosted ? '首次调用时由平台确认授权' : '授权会话有效，实际可用性以调用为准'}</> : <><CircleAlert size={14} aria-hidden="true" />{llm.error || '模型代理当前未就绪'}</>}</dd>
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
                <dd>{llm.hualong ? '研迹服务端' : hosted ? '由 TokenDance 保管' : '服务端加密会话'}</dd>
              </div>
            </dl>
          </section>
          <section className="settings-card settings-session-card" aria-labelledby="settings-session-title">
            <div className="settings-card-heading">
              <span className="settings-card-icon settings-icon-clay"><KeyRound size={17}/></span>
              <div><h2 id="settings-session-title">{llm.hualong ? '华龙 AI · 体验模式' : 'TokenDance · 词元跳动'}</h2>
              <p>{llm.hualong ? '仅本页有效，刷新后恢复 TokenDance。' : hosted ? '在平台的「模型授权」中管理或清除授权。' : '授权后可使用精读、论文问答和文献分析。'}</p></div>
            </div>
            {llm.hualong && <button className="button button-outline" disabled={credentialsLocked} onClick={resetHualong}>切回 TokenDance</button>}
            {!hosted && !llm.hualong && <div className="settings-key-input-row">
              <button className="button button-primary" disabled={credentialsLocked || pending} onClick={() => void change('connect')}>{llm.connected ? '重新授权' : '连接 TokenDance'}</button>
              {llm.connected && <button className="button button-outline" disabled={credentialsLocked || pending} onClick={() => void change('disconnect')}>断开连接</button>}
            </div>}
            <p role="status">{notice}</p>
            <section className="td-center" aria-label="TokenDance 账户与用量">
              <strong>TokenDance · 账户与用量</strong>
              <div className="td-stats"><span>本页成功调用<b>{usage.calls} 次</b></span><span>已报告用量<b>{usage.tokens.toLocaleString()} Tokens</b></span></div>
              <small>只计本页 TokenDance 成功响应，刷新清零，不含华龙。{usage.missing>0 ? `${usage.missing} 次未返回用量。` : ''}实际扣费以平台账单为准。</small>
              {!hosted && llm.connected && llm.ready && !llm.hualong && <AccountBalance/>}
              <div className="td-links">{[['credits','余额、充值与兑换'],['keys','管理密钥与额度'],['activity/requests','调用记录'],['models','模型价格']].map(([path,label])=><a key={path} href={`https://tokendance.space/${path}`} onClick={openAccount} target="_blank" rel="noopener noreferrer">{label} ↗</a>)}</div>
              {linkHelp && <span role="status" className="settings-link-help">{linkHelp}<input readOnly aria-label="复制访问地址" value={linkUrl} onFocus={e=>e.target.select()} onClick={e=>e.currentTarget.select()}/></span>}
              <small>平台价，无应用加价。个人优惠以平台实际结算为准。{hosted && '首次使用请按平台提示授权。余额不足时请保留本页，充值后返回并点击「已充值，继续」，无需重新提交任务。'}</small>
            </section>
            {llm.hualong ? <p>本页 AI 任务所需文本通过魔搭发送给华龙，费用由研迹承担。</p> : <div className="settings-billing-note"><Sun size={14}/><p>AI 任务会发送所需论文文本，按平台价格从授权账户扣费，可能包含多次调用。本地规则免费。<br/>
</p></div>}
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
              <p>研迹不在浏览器存储授权密钥。自部署版会话最长 8 小时，同一站点标签页共享，服务重启后需要重新授权。</p>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

function AccountBalance() {
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [code,setCode]=useState('');
  async function request(redeem:boolean) {
    if(busy || (redeem && !code.trim())) return;
    setBusy(true);setMessage('正在向平台核实…');
    try {
      const amount=await accountAmount(redeem?code.trim():undefined,AbortSignal.timeout(15000));
      setMessage(`${redeem?'兑换成功，新增额度':'账户可用余额'}：¥${(amount/1000000).toFixed(6)}`);
    } catch {setMessage('未确认操作结果，请核对平台记录后再试。');}
    finally {setCode('');setBusy(false);}
  }
  return <div className="td-balance"><button type="button" className="button button-outline" disabled={busy} onClick={()=>void request(false)}>查询余额</button>
    <input type="password" autoComplete="off" aria-label="平台兑换码" placeholder="平台兑换码" value={code} maxLength={256} disabled={busy} onChange={e=>setCode(e.target.value)}/>
    <button type="button" className="button button-outline" disabled={busy||!code.trim()} onClick={()=>void request(true)}>确认兑换至当前账户</button>
    <span role="status">{message}</span></div>;
}
