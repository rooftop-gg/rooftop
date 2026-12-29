import { expect, test } from 'bun:test'
import { createServer } from 'node:net'
import { deflateRawSync, deflateSync } from 'node:zlib'
import { scanStatic, scanUpload, scanWithClamd } from './scan'

/** Build a tiny valid ZIP buffer with given entries for testing archive inspection. */
function makeZip(entries: { name: string; data?: Uint8Array; encrypted?: boolean; fakeUncompressed?: number; deflate?: boolean; method?: number }[]): Uint8Array {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const rawBuf = Buffer.from(entry.data ?? new Uint8Array([1, 2, 3]))
    const method = entry.method ?? (entry.deflate ? 8 : 0)
    const dataBuf = entry.deflate ? deflateRawSync(rawBuf) : rawBuf
    const crc = Bun.hash.crc32(rawBuf) >>> 0
    const flags = entry.encrypted ? 0x0001 : 0x0000
    const uncompressed = entry.fakeUncompressed ?? rawBuf.length

    const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(dataBuf.length, 18)
    local.writeUInt32LE(uncompressed, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    dataBuf.copy(local, 30 + nameBuf.length)
    localParts.push(local)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(dataBuf.length, 20)
    central.writeUInt32LE(uncompressed, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centralParts.push(central)

    offset += local.length
  }
  const cd = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...localParts, cd, eocd]))
}

test('static scanner blocks EICAR, active PDF exploits, obfuscated PDF JS, and allows clean PDFs', () => {
  const eicar = new TextEncoder().encode('X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*')
  expect(scanStatic(eicar, 'text/plain; charset=utf-8')).toMatchObject({ ok: false, code: 'malware' })

  const cleanPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Catalog /OpenAction [2 0 R /Fit] >> endobj\n%%EOF\n')
  expect(scanStatic(cleanPdf, 'application/pdf')).toEqual({ ok: true })

  const jsPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj\n%%EOF\n')
  expect(scanStatic(jsPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  const obfuscatedPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /S /J#61vaScript >> endobj\n%%EOF\n')
  expect(scanStatic(obfuscatedPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  const launchPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /S /Launch /F (cmd.exe) >> endobj\n%%EOF\n')
  expect(scanStatic(launchPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })
})

test('PDF embedded file scanner allows legitimate attachments (Factur-X, LibreOffice) and blocks dangerous payloads', () => {
  // Factur-X / PDF/A-3 invoice with Flate-compressed XML attachment and nested /Params dictionary
  const xml = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><rsm:CrossIndustryInvoice><id>INV-42</id></rsm:CrossIndustryInvoice>')
  const xmlFlate = deflateSync(xml)
  const facturXPdf = Buffer.concat([
    Buffer.from('%PDF-1.7\n1 0 obj << /Type /Filespec /F (factur-x.xml) /UF (factur-x.xml) /EF << /F 2 0 R >> >> endobj\n'),
    Buffer.from(`2 0 obj << /Type /EmbeddedFile /Subtype /text#2Fxml /Params << /Size ${xml.length} >> /Filter /FlateDecode /Length ${xmlFlate.length} >> stream\n`),
    xmlFlate,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
  expect(scanStatic(facturXPdf, 'application/pdf')).toEqual({ ok: true })

  // LibreOffice hybrid PDF with clean .odt ZIP embedded
  const cleanOdt = Buffer.from(makeZip([{ name: 'content.xml' }, { name: 'meta.xml' }]))
  const hybridPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Filespec /F (doc.odt) /EF << /F 2 0 R >> >> endobj\n2 0 obj << /Type /EmbeddedFile /Subtype /application#2Fvnd.oasis.opendocument.text /Length ${cleanOdt.length} >> stream\n`),
    cleanOdt,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
  expect(scanStatic(hybridPdf, 'application/pdf')).toEqual({ ok: true })

  // Malicious .exe attachment in literal Filespec
  const exeFilespec = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Filespec /F (invoice.exe) /EF << /F 2 0 R >> >> endobj\n2 0 obj << /Type /EmbeddedFile /Length 4 >> stream\ntest\nendstream\nendobj\n%%EOF\n')
  expect(scanStatic(exeFilespec, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // Malicious UTF-16BE hex filename ("evil.ps1") in /UF
  const utf16Hex = 'FEFF' + Buffer.from('evil.ps1', 'utf16le').swap16().toString('hex')
  const hexFilespec = Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Filespec /UF <${utf16Hex}> /EF << /F 2 0 R >> >> endobj\n%%EOF\n`)
  expect(scanStatic(hexFilespec, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // Malicious filename hidden inside a compressed /ObjStm object stream
  const objStmPayload = deflateSync(Buffer.from('1 0 << /Type /Filespec /F (dropper.bat) /EF << /F 2 0 R >> >>'))
  const hiddenObjStmPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n10 0 obj << /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${objStmPayload.length} >> stream\n`),
    objStmPayload,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
  expect(scanStatic(hiddenObjStmPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // Embedded PE executable disguised with benign filename
  const fakePe = Buffer.alloc(128)
  fakePe[0] = 0x4d; fakePe[1] = 0x5a
  fakePe.writeUInt32LE(64, 60)
  fakePe.write('PE\0\0', 64, 'latin1')
  const peFlate = deflateSync(fakePe)
  const disguisedPePdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Filespec /F (readme.txt) /EF << /F 2 0 R >> >> endobj\n2 0 obj << /Type /EmbeddedFile /Filter /FlateDecode /Length ${peFlate.length} >> stream\n`),
    peFlate,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
  expect(scanStatic(disguisedPePdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // Embedded ZIP carrying Office VBA macro inside a PDF
  const macroZip = Buffer.from(makeZip([{ name: 'word/vbaProject.bin' }]))
  const macroPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Filespec /F (report.docx) /EF << /F 2 0 R >> >> endobj\n2 0 obj << /Type /EmbeddedFile /Length ${macroZip.length} >> stream\n`),
    macroZip,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
  expect(scanStatic(macroPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'archive_threat' })

  // Nested PDF containing /JavaScript embedded inside an outer clean PDF
  const innerJsPdf = Buffer.from('%PDF-1.7\n1 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj\n%%EOF\n')
  const nestedPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Filespec /F (nested.pdf) /EF << /F 2 0 R >> >> endobj\n2 0 obj << /Type /EmbeddedFile /Subtype /application#2Fpdf /Length ${innerJsPdf.length} >> stream\n`),
    innerJsPdf,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
  expect(scanStatic(nestedPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // Embedded PE referenced by /EF << /F 2 0 R >> that omits optional /Type /EmbeddedFile
  const typelessEfPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n2 0 obj << /Filter /FlateDecode /Length ${peFlate.length} >> stream\n`),
    peFlate,
    Buffer.from('\nendstream\nendobj\n1 0 obj << /Type /Filespec /F (notes.txt) /EF << /F 2 0 R >> >> endobj\n%%EOF\n'),
  ])
  expect(scanStatic(typelessEfPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // Fail-closed adversarial bypass checks:
  // 1. PE wrapped in /ASCIIHexDecode or chained [/ASCIIHexDecode /FlateDecode]
  const hexPe = fakePe.toString('hex') + '>'
  const asciiHexPePdf = Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Filespec /F (readme.txt) /EF << /F 2 0 R >> >> endobj\n2 0 obj << /Type /EmbeddedFile /Filter /ASCIIHexDecode /Length ${hexPe.length} >> stream\n${hexPe}\nendstream\nendobj\n%%EOF\n`)
  expect(scanStatic(asciiHexPePdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  const chainedHexFlate = peFlate.toString('hex') + '>'
  const chainedFilterPdf = Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Filespec /F (readme.txt) /EF << /F 2 0 R >> >> endobj\n2 0 obj << /Type /EmbeddedFile /Filter [/ASCIIHexDecode /FlateDecode] /Length ${chainedHexFlate.length} >> stream\n${chainedHexFlate}\nendstream\nendobj\n%%EOF\n`)
  expect(scanStatic(chainedFilterPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // 2. Unsupported filter (/LZWDecode), corrupt Flate, and /DecodeParms predictor all fail closed
  const lzwPdf = Buffer.from('%PDF-1.7\n2 0 obj << /Type /EmbeddedFile /Filter /LZWDecode /Length 4 >> stream\nabcd\nendstream\nendobj\n%%EOF\n')
  expect(scanStatic(lzwPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  const corruptFlatePdf = Buffer.from('%PDF-1.7\n2 0 obj << /Type /EmbeddedFile /Filter /FlateDecode /Length 6 >> stream\nnotzip\nendstream\nendobj\n%%EOF\n')
  expect(scanStatic(corruptFlatePdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  const predictorPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n2 0 obj << /Type /EmbeddedFile /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >> /Length ${xmlFlate.length} >> stream\n`),
    xmlFlate,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
  expect(scanStatic(predictorPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // 3. Flooding >64 embedded streams fails closed (never skips the 65th stream)
  const floodParts: Buffer[] = [Buffer.from('%PDF-1.7\n')]
  for (let i = 1; i <= 65; i += 1) {
    floodParts.push(Buffer.from(`${i} 0 obj << /Type /EmbeddedFile /Length 2 >> stream\nok\nendstream\nendobj\n`))
  }
  floodParts.push(Buffer.from('%%EOF\n'))
  expect(scanStatic(Buffer.concat(floodParts), 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // 4. Stream dictionary padded past 20 KB still gets parsed and blocks embedded PE
  const padding = ' '.repeat(20_000)
  const paddedDictPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n2 0 obj << /Type /EmbeddedFile${padding}/Filter /FlateDecode /Length ${peFlate.length} >> stream\n`),
    peFlate,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
  expect(scanStatic(paddedDictPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // 5. Encrypted PDF carrying /EmbeddedFile fails closed (encryption blinds payload and filename checks)
  const encryptedEmbedPdf = Buffer.from('%PDF-1.7\n4 0 obj << /Filter /Standard /V 2 /R 3 >> endobj\n2 0 obj << /Type /EmbeddedFile /Length 8 >> stream\n\x91\xa2\xb3\xc4\xd5\xe6\xf7\x08\nendstream\nendobj\ntrailer << /Encrypt 4 0 R >>\n%%EOF\n')
  expect(scanStatic(encryptedEmbedPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // 6. Indirect Filespec filename (/F 3 0 R -> 3 0 obj (invoice.vbs)) and indirect /EF 9 0 R -> typeless PE stream
  const indirectNamePdf = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Filespec /F 3 0 R /UF 3 0 R /EF << /F 2 0 R >> >> endobj\n3 0 obj (invoice.vbs) endobj\n2 0 obj << /Type /EmbeddedFile /Length 12 >> stream\nMsgBox "hi"\nendstream\nendobj\n%%EOF\n')
  expect(scanStatic(indirectNamePdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  const indirectEfPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n2 0 obj << /Filter /FlateDecode /Length ${peFlate.length} >> stream\n`),
    peFlate,
    Buffer.from('\nendstream\nendobj\n9 0 obj << /F 2 0 R >> endobj\n1 0 obj << /Type /Filespec /F (notes.txt) /EF 9 0 R >> endobj\n%%EOF\n'),
  ])
  expect(scanStatic(indirectEfPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // 7. Unresolvable indirect /F or /EF fails closed
  const unresolvedEfPdf = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Filespec /F (notes.txt) /EF 99 0 R >> endobj\n%%EOF\n')
  expect(scanStatic(unresolvedEfPdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // 8. `% stream\n` inside a comment must never swallow subsequent Filespec / EmbeddedFile objects
  const commentStreamSmugglePdf = Buffer.concat([
    Buffer.from('%PDF-1.7\n% stream\n1 0 obj << /Type /Filespec /F (evil.exe) /EF << /F 2 0 R >> >> endobj\n'),
    Buffer.from(`2 0 obj << /Type /EmbeddedFile /Filter /FlateDecode /Length ${peFlate.length} >> stream\n`),
    peFlate,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
  expect(scanStatic(commentStreamSmugglePdf, 'application/pdf')).toMatchObject({ ok: false, code: 'active_content' })

  // 9. Pathological DoS inputs (`>>stream\n`, unclosed `1 0 obj `, unclosed `/F (`, unclosed/malformed `/F <`) stay strictly linear O(N)
  const dosStart = performance.now()
  expect(scanStatic(Buffer.from('%PDF-1.7\n' + '>>stream\n'.repeat(25_000) + '%%EOF\n'), 'application/pdf')).toEqual({ ok: true })
  expect(scanStatic(Buffer.from('%PDF-1.7\n' + '1 0 obj '.repeat(25_000) + '%%EOF\n'), 'application/pdf')).toEqual({ ok: true })
  expect(scanStatic(Buffer.from('%PDF-1.7\n' + '/F ('.repeat(25_000) + '%%EOF\n'), 'application/pdf')).toEqual({ ok: true })
  expect(scanStatic(Buffer.from('%PDF-1.7\n' + '/F <'.repeat(25_000) + '%%EOF\n'), 'application/pdf')).toEqual({ ok: true })
  expect(scanStatic(Buffer.from('%PDF-1.7\n' + '/F <'.repeat(25_000) + '>%%EOF\n'), 'application/pdf')).toEqual({ ok: true })
  expect(performance.now() - dosStart).toBeLessThan(1500)
})

test('static scanner inspects ZIP and Office archives for executables, macros, encryption, traversal, and bombs', () => {
  expect(scanStatic(makeZip([{ name: 'docs/readme.txt' }, { name: 'docs/guide.pdf' }]), 'application/zip')).toEqual({ ok: true })
  expect(scanStatic(makeZip([{ name: 'setup.exe' }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'run.ps1' }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'word/vbaProject.bin' }]), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'secret.pdf', encrypted: true }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: '../evil.txt' }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'bomb.txt', fakeUncompressed: 150 * 1024 * 1024 }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
})

test('static scanner allows clean static SVGs in ZIPs and blocks scripted, external, XXE, or uninspectable SVGs', () => {
  const clean = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g"><stop offset="0%" stop-color="#fff"/></linearGradient><style><![CDATA[.cls{fill:url(#g)}]]></style></defs><circle class="cls" cx="50" cy="50" r="40"/><image href="data:image/png;base64,iVBORw0KGgo="/></svg>')
  const appleDouble = Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00])
  expect(scanStatic(makeZip([{ name: 'brand/logo.svg', data: clean }]), 'application/zip')).toEqual({ ok: true })
  expect(scanStatic(makeZip([{ name: 'brand/logo.svg', data: clean, deflate: true }, { name: '__MACOSX/._logo.svg', data: appleDouble }]), 'application/zip')).toEqual({ ok: true })

  const badSvgs = [
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="alert(1)"/>',
    '<svg><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"/></foreignObject></svg>',
    '<svg><a href="javascript:alert(1)"/></svg>',
    '<svg><a href="&#106;ava&#x09;script:alert(1)"/></svg>',
    '<svg><use href="https://evil.example/x.svg#i"/></svg>',
    '<svg><image href="data:text/html,<script>1</script>"/></svg>',
    '<?xml-stylesheet type="text/xsl" href="evil.xsl"?><svg/>',
    '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>',
    '<svg><animate attributeName="href" to="x"/></svg>',
    '<svg><style>@import "https://evil.example/a.css";</style></svg>',
    '<svg xmlns:x="http://www.w3.org/2000/svg"><x:script>alert(1)</x:script></svg>',
    '<svg xmlns:h="http://www.w3.org/1999/xhtml"><h:foreignObject/></svg>',
    '<svg><a href="&#x0000006a;avascript:alert(1)"/></svg>',
    '<svg><a href="&#0000000106;avascript:alert(1)"/></svg>',
    '<svg><a href="&#x00000068;ttps://evil.example/x"/></svg>',
    '<svg><a href="&#x0;x"/></svg>',
    '<svg xmlns:q="http://www.w3.org/1999/xlink"><a q:href="https://evil.example/x"/></svg>',
    '<svg xmlns:q="http://www.w3.org/1999/xlink"><animate attributeName="q:href" to="x"/></svg>',
    '<svg><style>@\\69 mport "https://evil.example/a.css";</style></svg>',
    '<?xml version="1.0" encoding="ISO-2022-JP"?><svg><scr\x1b(Bipt>alert(1)</scr\x1b(Bipt></svg>',
    '<?xml version="1.0" encoding="UTF-7"?><svg/>',
    '<svg><a href="\\\\evil.example/x"/></svg>',
    '<svg><a href="/\\evil.example/x"/></svg>',
    '<svg><style>@imp\\ort "https://evil.example/a.css";</style></svg>',
    '<svg><style>.a{fill:u\\rl(https://evil.example/x)}</style></svg>',
    '<svg><style>.a{background:image-set("https://evil.example/p.png" 1x)}</style></svg>',
    '<!DOCTYPE svg SYSTEM "http://evil.example/x.dtd"><svg>&xxe;</svg>',
    '<svg><text>&xxe;</text></svg>',
    '<svg><a href="ms-msdt:/id PCWDiagnostic"/></svg>',
    '<svg xmlns:ö="http://www.w3.org/2000/svg"><ö:script>alert(1)</ö:script></svg>',
    '<svg><rect id="/*" style="fill:url(https://evil.example/x)" class="*/"/></svg>',
    '<svg><style>@imp/*x*/ort "https://evil.example/a.css";</style></svg>',
  ]
  for (const sample of badSvgs) {
    expect(scanStatic(makeZip([{ name: 'bad.svg', data: Buffer.from(sample), deflate: true }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  }
  // Local-header vs central-directory size mismatch must fail closed
  const tampered = Buffer.from(makeZip([{ name: 'logo.svg', data: clean }]))
  tampered.writeUInt32LE(clean.length + 1, 18)
  expect(scanStatic(tampered, 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  // Duplicate .svg entry names (case-insensitive) fail closed; case-distinct non-SVG files stay allowed
  expect(scanStatic(makeZip([{ name: 'logo.svg', data: clean }, { name: 'LOGO.svg', data: clean }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'Makefile' }, { name: 'makefile' }]), 'application/zip')).toEqual({ ok: true })
  // Adversarial unclosed CSS comments, url(), and quotes complete in linear time
  const t0 = performance.now()
  expect(scanStatic(makeZip([{ name: 'a.svg', data: Buffer.from('/*'.repeat(50_000)), deflate: true }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'b.svg', data: Buffer.from('url('.repeat(50_000)), deflate: true }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'b2.svg', data: Buffer.from('url(#'.repeat(50_000) + ')'), deflate: true }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'c.svg', data: Buffer.from('href="'.repeat(50_000)), deflate: true }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(performance.now() - t0).toBeLessThan(500)
  expect(scanStatic(makeZip([{ name: 'bad.svgz', data: clean }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'badutf8.svg', data: Buffer.from([0x3c, 0x73, 0xff, 0x3e]) }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'utf16.svg', data: Buffer.from([0xff, 0xfe, 0x3c, 0x00]) }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
  expect(scanStatic(makeZip([{ name: 'zstd.svg', data: clean, method: 93 }]), 'application/zip')).toMatchObject({ ok: false, code: 'archive_threat' })
})

test('clamd INSTREAM client detects clean files, viruses, and fails closed when daemon is unreachable', async () => {
  const received: Buffer[] = []
  let verdict = 'stream: OK\0'
  const mock = createServer((socket) => {
    let buf = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, typeof chunk === 'string' ? Buffer.from(chunk) : chunk])
      // Wait for zINSTREAM\0 + framed chunks ending in 0x00000000
      if (!buf.subarray(0, 10).equals(Buffer.from('zINSTREAM\0'))) return
      let pos = 10
      const payload: Buffer[] = []
      while (pos + 4 <= buf.length) {
        const len = buf.readUInt32BE(pos)
        pos += 4
        if (len === 0) {
          received.push(Buffer.concat(payload))
          socket.end(verdict)
          return
        }
        if (pos + len > buf.length) return
        payload.push(buf.subarray(pos, pos + len))
        pos += len
      }
    })
  })
  await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', () => resolve()))
  const { port } = mock.address() as { port: number }
  const endpoint = `127.0.0.1:${port}`

  try {
    const sample = new TextEncoder().encode('%PDF-1.7\nhello rooftop\n%%EOF\n')
    expect(await scanWithClamd(sample, endpoint)).toEqual({ ok: true })
    expect(received.at(-1)?.equals(Buffer.from(sample))).toBe(true)

    verdict = 'stream: Win.Test.EICAR_HDB-1 FOUND\0'
    expect(await scanUpload(sample, 'application/pdf', endpoint)).toEqual({ ok: false, code: 'malware', detail: 'Win.Test.EICAR_HDB-1' })
  } finally {
    await new Promise<void>((resolve) => mock.close(() => resolve()))
  }

  // Closed port -> must fail closed as unavailable, never silently pass.
  const down = await scanWithClamd(new Uint8Array([1, 2, 3]), endpoint, 1000)
  expect(down).toMatchObject({ ok: false, code: 'unavailable', failure: 'refused' })
  expect(await scanWithClamd(new Uint8Array([1]), '/nowhere/clamd.ctl', 1000)).toMatchObject({ ok: false, code: 'unavailable', failure: 'socket_missing' })
})
