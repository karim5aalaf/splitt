/**
 * A one-page PDF clearly marked "SPLITT DEMO — Not a real document". Used for the demo accounts and for
 * the "Use a sample document" button on test servers, so ID review can be tried without real photos.
 * Never offered in production (see the /me/documents/:type/sample route).
 */
export const SAMPLE_DOC_NAMES = {
  national_id_front: 'National ID - front',
  national_id_back: 'National ID - back',
  driver_license: 'Driving license',
  vehicle_license: 'Vehicle license',
  selfie: 'Selfie',
};

export function samplePdf(label) {
  const text = `BT /F1 20 Tf 24 160 Td (SPLITT DEMO) Tj /F1 13 Tf 0 -34 Td (Sample: ${label}) Tj 0 -22 Td (Not a real document) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 340 215] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
