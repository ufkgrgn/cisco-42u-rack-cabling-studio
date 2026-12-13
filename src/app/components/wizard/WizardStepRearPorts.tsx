import React, { useState } from 'react';
import { DeviceCatalogItem, PortDefinition, PortType } from '../../../core/types';
import { useI18n } from '../../i18n';

interface WizardStepRearPortsProps {
  device: Partial<DeviceCatalogItem>;
  onChange: (updates: Partial<DeviceCatalogItem>) => void;
}

export const WizardStepRearPorts: React.FC<WizardStepRearPortsProps> = ({ device, onChange }) => {
  const { t } = useI18n();
  const rearPorts = device.rearPorts || [];
  const [hasMgmt, setHasMgmt] = useState<boolean>(rearPorts.some(p => p.id === 'mgmt0' || p.id === 'mgmt'));
  const [hasConsole, setHasConsole] = useState<boolean>(rearPorts.some(p => p.id === 'console'));
  const [inletType, setInletType] = useState<PortType>('c14');

  const updateRearPorts = (includeMgmt: boolean, includeConsole: boolean, psuType: PortType) => {
    const newRear: PortDefinition[] = [];

    // Management Port
    if (includeMgmt) {
      newRear.push({
        id: 'mgmt',
        name: 'MGMT (OOB)',
        type: 'rj45',
        speed: '1G',
        xPct: 0.12,
        yPct: 0.50,
        facing: 'rear'
      });
    }

    // Console Port
    if (includeConsole) {
      newRear.push({
        id: 'console',
        name: 'Console (RJ45)',
        type: 'rj45',
        xPct: 0.22,
        yPct: 0.50,
        facing: 'rear'
      });
    }

    // Power Supplies
    if (device.powerWatts && device.powerWatts > 0) {
      newRear.push({
        id: 'psu_1',
        name: `PSU 1 (${psuType.toUpperCase()})`,
        type: psuType,
        xPct: 0.80,
        yPct: 0.50,
        facing: 'rear'
      });

      if (device.dualPsu) {
        newRear.push({
          id: 'psu_2',
          name: `PSU 2 (${psuType.toUpperCase()})`,
          type: psuType,
          xPct: 0.90,
          yPct: 0.50,
          facing: 'rear'
        });
      }
    }

    onChange({ rearPorts: newRear });
  };

  return (
    <div className="space-y-4">
      <div className="border-b border-gray-700/60 pb-2">
        <h3 className="text-sm font-semibold text-white">{t('Adım 5: Arka Panel I/O & Güç Girişleri', 'Step 5: Rear Panel I/O & Power Inlets')}</h3>
        <p className="text-xs text-gray-400">{t('Arka yüzeydeki AC güç soketlerini, bant dışı yönetim (OOB) ve konsol portlarını tanımlayın.', 'Configure rear AC power inlets, out-of-band management (OOB), and console ports.')}</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Out of Band Management */}
        <div className="bg-[#161f30] p-3 rounded-lg border border-[#232f45]">
          <span className="block text-xs font-semibold text-white mb-1">{t('Bant Dışı Yönetim Portu (OOB MGMT)', 'Out-of-Band Management Port (OOB MGMT)')}</span>
          <p className="text-[11px] text-gray-400 mb-2">
            {t('Özel yönetim ağı bağlantısı için 1G RJ45 portu ekler (Cisco mgmt0, Dell iDRAC, HPE iLO).', 'Adds a dedicated 1G RJ45 port for management traffic (Cisco mgmt0, Dell iDRAC, HPE iLO).')}
          </p>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={hasMgmt}
              onChange={(e) => {
                setHasMgmt(e.target.checked);
                updateRearPorts(e.target.checked, hasConsole, inletType);
              }}
              className="w-4 h-4 rounded text-sky-500 bg-gray-900 border-gray-700 focus:ring-sky-500"
            />
            <span className="text-xs text-sky-300 font-medium">{t('Arka Yüze MGMT Portu Ekle', 'Add Rear MGMT Port')}</span>
          </label>
        </div>

        {/* Serial Console */}
        <div className="bg-[#161f30] p-3 rounded-lg border border-[#232f45]">
          <span className="block text-xs font-semibold text-white mb-1">{t('Seri Konsol Portu (Console)', 'Serial Console Port')}</span>
          <p className="text-[11px] text-gray-400 mb-2">
            {t('Konsol sunucusu veya yerel yönetim için arka panele RJ45 seri port ekler.', 'Adds a rear RJ45 serial port for console server or local administration.')}
          </p>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={hasConsole}
              onChange={(e) => {
                setHasConsole(e.target.checked);
                updateRearPorts(hasMgmt, e.target.checked, inletType);
              }}
              className="w-4 h-4 rounded text-sky-500 bg-gray-900 border-gray-700 focus:ring-sky-500"
            />
            <span className="text-xs text-sky-300 font-medium">{t('Arka Yüze Konsol Portu Ekle', 'Add Rear Console Port')}</span>
          </label>
        </div>

        {/* Power Inlet Type */}
        <div className="col-span-2 bg-[#161f30] p-3 rounded-lg border border-[#232f45]">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-amber-400">{t('AC Güç Soketi Standart Tipi', 'AC Power Inlet Standard')}</span>
            <span className="text-xs text-gray-300">
              {device.dualPsu ? t('2x Yedekli Giriş', '2x Redundant Inlets') : t('1x Giriş', '1x Inlet')}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {[
              { type: 'c14', label: t('IEC C14 (Standart 10A/15A)', 'IEC C14 (Standard 10A/15A)'), desc: t('1000W altı anahtar/sunucular', 'Switches/servers under 1000W') },
              { type: 'c20', label: t('IEC C20 (Yüksek Güç 16A/20A)', 'IEC C20 (High Power 16A/20A)'), desc: t('1000W+ sunucular, PDU, omurga', '1000W+ servers, PDU, core chassis') },
              { type: 'terminal', label: t('DC / Terminal Blok', 'DC / Terminal Block'), desc: t('-48V Telekom DC besleme', '-48V Telecom DC feed') }
            ].map((opt) => (
              <button
                key={opt.type}
                type="button"
                onClick={() => {
                  setInletType(opt.type as PortType);
                  updateRearPorts(hasMgmt, hasConsole, opt.type as PortType);
                }}
                className={`p-2 rounded text-left border transition ${
                  inletType === opt.type
                    ? 'bg-amber-950/40 border-amber-500 text-white'
                    : 'bg-[#1f2937] border-gray-700 text-gray-300 hover:bg-[#283548]'
                }`}
              >
                <div className="text-xs font-bold">{opt.label}</div>
                <div className="text-[10px] text-gray-400 mt-0.5">{opt.desc}</div>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="text-xs text-gray-400 px-1">
        {t('Tanımlı Arka Panel Port Sayısı:', 'Defined Rear Ports:')} <strong className="text-white">{rearPorts.length}</strong>
      </div>
    </div>
  );
};
