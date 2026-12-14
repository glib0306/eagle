// License: Eagle Engine's QR code license (machine ID and developer role), this workstation's
// machine ID, and installing a new license QR code issued by QR Generator.
import { bridge, post, del, errorText, ServerLicense } from '../api';
import { useSession } from '../store';
import { Badge, Btn, ErrorBox, InfoRows, Loading, PageHead, Panel, useLoad } from '@shared/ui';
import { LicenseCard, LicenseInstall, MachineId } from '@shared/license';

export default function LicensePage() {
  const s = useSession();
  const { data, error, reload } = useLoad<ServerLicense>(() => bridge.license(), []);
  const manage = s.can('settings.manage');
  // The page and the IDE's toolbar and locked studios (store.tsx) read the license again.
  const changed = () => { reload(); window.dispatchEvent(new Event('eagle-license-changed')); };
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!data) return <div className="page"><Loading /></div>;
  const functions = Object.keys(data.featureRoles || {}).filter((f) => f.indexOf(':') < 0);
  return (
    <div className="page">
      <PageHead icon="key" title="License" subtitle="QR code license of Eagle Engine: the licensed computer and the IDE developer role">
        <Badge status={data.licensed ? 'active' : 'invalid'}>{data.licensed ? 'Licensed' : 'Not licensed'}</Badge>
        <Btn icon="refresh" onClick={changed}>Refresh</Btn>
      </PageHead>
      <div className="grid2">
        <Panel title="Eagle Engine license" icon="shield">
          <LicenseCard info={data} title="Eagle Engine license" />
          {manage && data.licensed ? <div className="row" style={{ marginTop: 12 }}><Btn kind="danger" icon="trash" onClick={async () => {
            if (!window.confirm('Remove the Eagle Engine license? Until a new license is installed nobody can sign in, and the IDE cannot work with Eagle Engine.')) return;
            try { await del('/license'); } catch (e) { s.toast(errorText(e), 'error'); } changed();
          }}>Remove license</Btn></div> : null}
        </Panel>
        <Panel title="This workstation" icon="monitor">
          <MachineId id={data.clientMachineId} label="Machine ID of this workstation" />
          <InfoRows rows={[
            ['Use from here', data.usable ? 'Allowed' : data.reason],
            ['Licensed computer', data.license ? data.license.machineId : null]
          ]} />
        </Panel>
        <Panel title="Install or replace the license" icon="qr">
          {manage ? <LicenseInstall onInstall={async (code) => { await post('/license', { code }); s.toast('License installed', 'success'); changed(); }} />
            : <div className="dim">Only administrators with the Manage settings permission can change the license.</div>}
        </Panel>
        <Panel title="IDE functions by role" icon="code">
          <table className="table">
            <thead><tr><th>Function</th><th>Lowest role</th><th>On this server</th></tr></thead>
            <tbody>{functions.map((f) => {
              const ok = !!data.features && data.features.indexOf(f) >= 0;
              return <tr key={f}><td>{data.featureLabels[f] || f}</td><td>{data.featureRoles[f].charAt(0).toUpperCase() + data.featureRoles[f].slice(1)}</td><td><Badge status={ok ? 'active' : 'disabled'}>{ok ? 'Allowed' : 'Locked'}</Badge></td></tr>;
            })}</tbody>
          </table>
        </Panel>
      </div>
    </div>
  );
}
