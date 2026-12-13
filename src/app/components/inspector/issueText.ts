import type {EngineeringIssue,EngineeringIssueCode} from '../../../core/domain/engineeringChecks';
import type {NetworkRuleCode} from '../../../core/domain/networkRules';
import type {ProjectLookupIndexes} from '../../../core/state/projectStore';
import {cableLabel} from '../../../core/domain/cableLabels';

export const issueTitles:Record<EngineeringIssueCode,string>={
  DESIGN_REVIEW:'Tasarım incelemesi', DEPTH_OVERFLOW:'Cihaz kabinden derin',
  DEPTH_TIGHT_CLEARANCE:'Arka boşluk dar', WEIGHT_CAPACITY_EXCEEDED:'Ağırlık sınırı aşıldı',
  WEIGHT_CAPACITY_WARNING:'Ağırlık sınıra yakın', DEVICE_OUT_OF_BOUNDS:'Kabin sınırı aşıldı',
  DEVICE_U_COLLISION:'Cihazlar aynı yuvada', PDU_OVERLOAD:'PDU kapasitesi aşıldı',
  POWER_LOAD_CRITICAL:'Kritik güç yükü', POWER_LOAD_WARNING:'Yüksek güç yükü',
  PDU_REDUNDANCY_OVERLOAD:'Yedek PDU kapasitesi yetersiz', RACK_NO_PDU:'Kabinde PDU yok',
  DUAL_PSU_REDUNDANCY_DEGRADED:'Güç kaynağı yedekliliği eksik', UNKNOWN_CATALOG_ITEM:'Katalog kaydı eksik',
  DANGLING_CABLE_RACK:'Kabin bulunamadı', DANGLING_CABLE_DEVICE:'Cihaz bulunamadı',
  DANGLING_CABLE_PORT:'Port bulunamadı', INCOMPATIBLE_CABLE_ENDPOINTS:'Uyumsuz bağlantı uçları',
  CABLE_RULE_WARNING:'Bağlantı kontrolü', DUPLICATE_SERIAL_NUMBER:'Seri numarası tekrarlanıyor',
  DUPLICATE_ASSET_TAG:'Demirbaş etiketi tekrarlanıyor'
};

const rules:Record<NetworkRuleCode,string>={
  SELF_PORT:'Bir port kendisine bağlanamaz.',
  SELF_LOOP:'İki uç aynı cihazda. Döngü riskini kontrol edin.',
  PASSIVE_LOOPBACK:'Aynı pasif panelde döngü oluşuyor.',
  PASSIVE_CROSS_CONNECT:'İki pasif panel arasında çapraz bağlantı var.',
  PORT_ALREADY_OCCUPIED:'Portlardan biri kullanımda.',
  COMBO_PORT_CONFLICT:'Ortak donanımı kullanan diğer port bağlı.',
  POWER_ISOLATION_VIOLATION:'Enerji portu veri portuna bağlanamaz.',
  POWER_GENDER_MISMATCH:'IEC giriş ve çıkış tipleri eşleşmiyor.',
  POWER_RATING_MISMATCH:'10 A C13 çıkış, 16 A C20 giriş için yetersiz.',
  POWER_CONNECTOR_ADAPTER:'C19 çıkış ile C14 giriş arasında C20–C13 adaptör kablosu gerekiyor.',
  MEDIA_MISMATCH:'Portların iletim ortamları farklı. Uygun modülü veya ortam dönüştürücüyü kontrol edin.',
  FORM_FACTOR_MISMATCH:'Modül ve yuva biçimleri uyuşmuyor.',
  CONNECTOR_HYBRID:'Farklı konnektörler için hibrit kabloyu doğrulayın.',
  BREAKOUT_REQUIRED:'Bu bağlantı için çoklu çıkış kablosu gerekiyor.',
  SPEED_MISMATCH:'Uçların bağlantı hızları uyuşmuyor.',
  SPEED_DOWNGRADE:'Bağlantı daha düşük hızda çalışabilir.',
  POE_BOTH_PSE:'Her iki uç da PoE sağlıyor. PoE anlaşmasını kontrol edin.',
  POE_PASSIVE_PASSTHROUGH:'PoE pasif panelden geçiyor. Yatay kablonun PoE ısıl sınırlarını kontrol edin.',
  POE_ACTIVE_TARGET:'Aktif cihaza bağlı portta PoE açık. Karşı ucun güç gereksinimini kontrol edin.',
  CABLE_CATEGORY_MISMATCH:'Kablo kategorisi portlara uygun değil.',
  MISSING_ENDPOINT:'Bağlantı ucu çözümlenemedi.'
};

// Older review records carry only the generated message. Preserve IDs and measured values.
export function reviewText(message:string){
  const split=message.lastIndexOf(' · ')+3;
  const start=split===2?0:split;
  const prefix=message.slice(0,start).replace(/^Duplicate (IP|MAC|Hostname) /,'Yinelenen $1 ').replace(/^Organizer U/,'Düzenleyici U');
  return prefix+message.slice(start)
    .replace(/^Field pull exceeds (.+)$/,'Saha çekme kuvveti $1 sınırını aşıyor.')
    .replace(/^Modeled bend below (.+)$/,'Hesaplanan bükülme yarıçapı $1 altında.')
    .replace(/^Door clearance short by (.+)$/,'Kapak boşluğu $1 eksik.')
    .replace('Order shorter than required run','Sipariş uzunluğu güzergâh için yetersiz.')
    .replace('opposing chassis overlap ','Ön ve arka şasi çakışması ')
    .replace('Vent gap','Havalandırma boşluğu').replace('Service access','Servis boşluğu')
    .replace('Intake to exhaust','Hava giriş ve çıkış aralığı')
    .replace('intake faces the rack rear. Verify cold aisle orientation.','Hava girişi arkada. Soğuk koridor yönünü kontrol edin.')
    .replace('oversubscription ','Kapasite paylaşım oranı ').replace(' exceeds design limit ',' > tasarım sınırı ').replace(' exceeds ',' > ')
    .replace('PoE demand exceeds budget','PoE bütçesi aşıldı.')
    .replace('connected port in empty slot ','Boş yuvada bağlı port var · ')
    .replace('unsupported module at ','Desteklenmeyen modül · ')
    .replace('open or disconnected ring. Verify both peer links on every member.','Halka açık veya kopuk. Her üyenin iki bağlantısını da kontrol edin.')
    .replace(/^bend (.+) below (.+) minimum$/,'Bükülme yarıçapı $1, gereken en az $2.')
    .replace('TX/RX mismatch','TX/RX uyumsuzluğu').replace('optical deficit ','Optik bütçe açığı ');
}

export function issueText(issue:EngineeringIssue,index:ProjectLookupIndexes) {
  const {entityRef:ref,code,details:d={}}=issue;
  const deviceName=(id:string)=>{const dev=index.deviceById.get(id);return dev?'U'+dev.startU+' · '+(dev.customLabel||dev.catalogId):id;};
  const name=ref.kind==='cable'?cableLabel(ref.id):ref.kind==='rack'?index.rackById.get(ref.id)?.name??ref.id:deviceName(ref.id);
  const at=name+' · ';
  switch(code){
    case 'DESIGN_REVIEW':return reviewText(issue.message);
    case 'INCOMPATIBLE_CABLE_ENDPOINTS':
    case 'CABLE_RULE_WARNING':return at+(rules[d.ruleCode as NetworkRuleCode]??issue.message);
    case 'DEPTH_OVERFLOW':return at+d.deviceDepthMm+' mm, kabin '+d.rackDepthMm+' mm. Taşma '+d.overflowMm+' mm.';
    case 'DEPTH_TIGHT_CLEARANCE':return at+'Kalan boşluk '+(Number(d.rackDepthMm)-Number(d.deviceDepthMm))+' mm.';
    case 'RACK_NO_PDU':return at+'Toplam güç '+d.totalWatts+' W. PDU tanımlanmamış.';
    case 'WEIGHT_CAPACITY_EXCEEDED':
    case 'WEIGHT_CAPACITY_WARNING':return at+d.totalWeightKg+' kg / '+d.maxLoadKg+' kg';
    case 'POWER_LOAD_WARNING':
    case 'POWER_LOAD_CRITICAL':
    case 'PDU_OVERLOAD':return at+d.totalWatts+' W / '+d.pduCapacityWatts+' W (%'+d.pduUtilizationPct+')';
    case 'PDU_REDUNDANCY_OVERLOAD':return at+d.totalWatts+' W, N−1 kapasitesi '+d.redundantPduCapacityWatts+' W.';
    case 'DUAL_PSU_REDUNDANCY_DEGRADED':return at+(d.redundancyStatus==='single-pdu-dual-feed'?'İki kaynak aynı PDU’ya bağlı.':'Bağlı güç kaynağı sayısı '+d.connectedPsuCount);
    case 'DEVICE_OUT_OF_BOUNDS':return at+'U'+d.startU+'–U'+d.topU+' / '+d.rackTotalU+'U';
    case 'DEVICE_U_COLLISION':return at+(d.face==='front'?'Ön':'Arka')+' yüz · '+deviceName(String(d.conflictingInstanceId));
    case 'UNKNOWN_CATALOG_ITEM':return at+String(d.catalogId);
    case 'DUPLICATE_SERIAL_NUMBER':
    case 'DUPLICATE_ASSET_TAG':return at+(d.serialNumber??d.assetTag)+' · '+deviceName(String(d.duplicateOf));
    default:return at+(d.side==='from'?'Başlangıç':'Hedef')+' · '+(d.portId??d.deviceInstanceId??d.rackId);
  }
}
