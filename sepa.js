/* RemesaLista - núcleo SEPA (navegador y Node). Genera ficheros, no mueve dinero. */
(function (global) {
  'use strict';
  const IBAN_LENGTHS = { ES:24, DE:22, FR:27, GB:22, IT:27, PT:25, NL:18, BE:16, IE:22, AT:20, CH:21, PL:28 };
  function cleanIban(v){ return String(v||'').replace(/[\s-]/g,'').toUpperCase(); }
  function formatIban(v){ return cleanIban(v).replace(/(.{4})/g,'$1 ').trim(); }
  function validIban(v){
    const iban = cleanIban(v);
    if(!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) return false;
    if(IBAN_LENGTHS[iban.slice(0,2)] && iban.length !== IBAN_LENGTHS[iban.slice(0,2)]) return false;
    if(iban.length < 15 || iban.length > 34) return false;
    const rearranged = iban.slice(4) + iban.slice(0,4);
    let remainder = 0;
    for(const ch of rearranged){
      const code = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0)-55) : ch;
      for(const d of code) remainder = (remainder*10 + Number(d)) % 97;
    }
    return remainder === 1;
  }
  function validBic(v){ return !v || /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(String(v).trim().toUpperCase()); }
  // Caracteres admitidos por SEPA: sin acentos ni eñe.
  function sepaText(v, max){
    let s = String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
      .replace(/Ñ/g,'N').replace(/ñ/g,'n').replace(/Ç/g,'C').replace(/ç/g,'c')
      .replace(/[^A-Za-z0-9\/\-?:().,'+ ]/g,' ').replace(/\s+/g,' ').trim();
    if(max) s = s.slice(0,max).trim();
    return s;
  }
  function esc(v){ return String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  function money(n){ return Number(n).toFixed(2); }
  function total(lines){ return Math.round(lines.reduce((a,l)=>a+Number(l.amount||0),0)*100)/100; }
  function stamp(d){ return d.toISOString().replace(/\.\d{3}Z$/,''); }
  function uid(prefix, date){
    const d = date || new Date();
    return (prefix + d.toISOString().replace(/[-:T.Z]/g,'').slice(0,14)).slice(0,35);
  }
  function validateBatch(batch){
    const errors = [];
    const c = batch.company || {};
    if(!sepaText(c.name)) errors.push('Falta el nombre de tu empresa.');
    if(!validIban(c.iban)) errors.push('El IBAN de tu empresa no es válido (revisa dígitos de control y longitud).');
    if(c.bic && !validBic(c.bic)) errors.push('El BIC de tu banco no tiene formato válido.');
    if(batch.type === 'cobros' && !sepaText(c.creditorId)) errors.push('Falta tu identificador de acreedor SEPA (te lo da tu banco).');
    if(!batch.date) errors.push('Falta la fecha de cobro/pago.');
    if(batch.date && batch.date < new Date().toISOString().slice(0,10)) errors.push('La fecha no puede ser anterior a hoy.');
    if(!batch.lines || !batch.lines.length) errors.push('Añade al menos una línea a la remesa.');
    (batch.lines||[]).forEach((l,i)=>{
      const n = i+1;
      if(!sepaText(l.name)) errors.push(`Línea ${n}: falta el nombre.`);
      if(!validIban(l.iban)) errors.push(`Línea ${n} (${l.name||'sin nombre'}): IBAN no válido.`);
      if(!(Number(l.amount) > 0)) errors.push(`Línea ${n} (${l.name||'sin nombre'}): importe debe ser mayor que 0.`);
      if(Number(l.amount) > 999999999.99) errors.push(`Línea ${n}: importe fuera de rango SEPA.`);
      if(batch.type === 'cobros'){
        if(!sepaText(l.mandateRef,35)) errors.push(`Línea ${n} (${l.name||'sin nombre'}): falta referencia de mandato.`);
        if(!l.mandateDate) errors.push(`Línea ${n} (${l.name||'sin nombre'}): falta fecha de firma del mandato.`);
        if(l.mandateDate && batch.date && l.mandateDate > batch.date) errors.push(`Línea ${n}: el mandato se firmó después de la fecha de cobro.`);
      }
    });
    return errors;
  }
  function agentXml(bic, indent){
    if(bic) return `${indent}<FinInstnId><BIC>${esc(String(bic).trim().toUpperCase())}</BIC></FinInstnId>`;
    return `${indent}<FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId>`;
  }
  /* Cobros por domiciliación: pain.008.001.02 (Cuaderno 19.14 CORE / 19.44 B2B).
     Un bloque PmtInf por combinación esquema+secuencia, como exige la norma. */
  function pain008(batch, now){
    const errors = validateBatch(batch); if(errors.length) throw new Error(errors.join('\n'));
    const d = now || new Date();
    const msgId = uid('RL', d);
    const groups = {};
    batch.lines.forEach(l=>{
      const key = (l.scheme||'CORE') + '|' + (l.sequence||'RCUR');
      (groups[key] = groups[key] || []).push(l);
    });
    let pmtInfs = '';
    Object.entries(groups).forEach(([key, lines], gi)=>{
      const [scheme, seq] = key.split('|');
      const txs = lines.map((l,i)=>`      <DrctDbtTxInf>
        <PmtId><EndToEndId>${esc(sepaText(l.reference || ('REC-'+(gi+1)+'-'+(i+1)),35))}</EndToEndId></PmtId>
        <InstdAmt Ccy="EUR">${money(l.amount)}</InstdAmt>
        <DrctDbtTx><MndtRltdInf><MndtId>${esc(sepaText(l.mandateRef,35))}</MndtId><DtOfSgntr>${l.mandateDate}</DtOfSgntr></MndtRltdInf></DrctDbtTx>
        <DbtrAgt>
${agentXml(l.bic,'          ')}
        </DbtrAgt>
        <Dbtr><Nm>${esc(sepaText(l.name,70))}</Nm></Dbtr>
        <DbtrAcct><Id><IBAN>${cleanIban(l.iban)}</IBAN></Id></DbtrAcct>
        <RmtInf><Ustrd>${esc(sepaText(l.concept || 'Recibo domiciliado',140))}</Ustrd></RmtInf>
      </DrctDbtTxInf>`).join('\n');
      pmtInfs += `    <PmtInf>
      <PmtInfId>${msgId}-${gi+1}</PmtInfId>
      <PmtMtd>DD</PmtMtd>
      <NbOfTxs>${lines.length}</NbOfTxs>
      <CtrlSum>${money(total(lines))}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl><LclInstrm><Cd>${scheme}</Cd></LclInstrm><SeqTp>${seq}</SeqTp></PmtTpInf>
      <ReqdColltnDt>${batch.date}</ReqdColltnDt>
      <Cdtr><Nm>${esc(sepaText(batch.company.name,70))}</Nm></Cdtr>
      <CdtrAcct><Id><IBAN>${cleanIban(batch.company.iban)}</IBAN></Id></CdtrAcct>
      <CdtrAgt>
${agentXml(batch.company.bic,'        ')}
      </CdtrAgt>
      <ChrgBr>SLEV</ChrgBr>
      <CdtrSchmeId><Id><PrvtId><Othr><Id>${esc(sepaText(batch.company.creditorId,35))}</Id><SchmeNm><Prtry>SEPA</Prtry></SchmeNm></Othr></PrvtId></Id></CdtrSchmeId>
${txs}
    </PmtInf>\n`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.008.001.02" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <CstmrDrctDbtInitn>
    <GrpHdr>
      <MsgId>${msgId}</MsgId>
      <CreDtTm>${stamp(d)}</CreDtTm>
      <NbOfTxs>${batch.lines.length}</NbOfTxs>
      <CtrlSum>${money(total(batch.lines))}</CtrlSum>
      <InitgPty><Nm>${esc(sepaText(batch.company.name,70))}</Nm></InitgPty>
    </GrpHdr>
${pmtInfs}  </CstmrDrctDbtInitn>
</Document>
`;
  }
  /* Pagos a proveedores/nóminas por transferencia: pain.001.001.03 (Cuaderno 34). */
  function pain001(batch, now){
    const errors = validateBatch(batch); if(errors.length) throw new Error(errors.join('\n'));
    const d = now || new Date();
    const msgId = uid('RL', d);
    const txs = batch.lines.map((l,i)=>`      <CdtTrfTxInf>
        <PmtId><EndToEndId>${esc(sepaText(l.reference || ('PAGO-'+(i+1)),35))}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">${money(l.amount)}</InstdAmt></Amt>
        <CdtrAgt>
${agentXml(l.bic,'          ')}
        </CdtrAgt>
        <Cdtr><Nm>${esc(sepaText(l.name,70))}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${cleanIban(l.iban)}</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>${esc(sepaText(l.concept || 'Pago proveedor',140))}</Ustrd></RmtInf>
      </CdtTrfTxInf>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${msgId}</MsgId>
      <CreDtTm>${stamp(d)}</CreDtTm>
      <NbOfTxs>${batch.lines.length}</NbOfTxs>
      <CtrlSum>${money(total(batch.lines))}</CtrlSum>
      <InitgPty><Nm>${esc(sepaText(batch.company.name,70))}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${msgId}-1</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <NbOfTxs>${batch.lines.length}</NbOfTxs>
      <CtrlSum>${money(total(batch.lines))}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf>
      <ReqdExctnDt>${batch.date}</ReqdExctnDt>
      <Dbtr><Nm>${esc(sepaText(batch.company.name,70))}</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>${cleanIban(batch.company.iban)}</IBAN></Id></DbtrAcct>
      <DbtrAgt>
${agentXml(batch.company.bic,'        ')}
      </DbtrAgt>
      <ChrgBr>SLEV</ChrgBr>
${txs}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>
`;
  }
  function generate(batch, now){ return batch.type === 'cobros' ? pain008(batch, now) : pain001(batch, now); }
  const api = { cleanIban, formatIban, validIban, validBic, sepaText, validateBatch, pain008, pain001, generate, total };
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  global.RemesaSEPA = api;
})(typeof window !== 'undefined' ? window : globalThis);
