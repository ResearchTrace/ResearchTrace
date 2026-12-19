// Read only word/document.xml. No embedded objects, macros or external relationships.
export async function wordXml(file: Blob): Promise<string> {
  if (file.size > 30*1024*1024) throw Error('Word 文件超过 30 MB，请拆分后再导入。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const u16 = (n:number) => view.getUint16(n,true);
  const u32 = (n:number) => view.getUint32(n,true);
  const invalid = () => new Error('无法读取 DOCX，请确认文件未加密、未损坏，并另存为 .docx。');
  let end = bytes.length-22;
  while (end>=0 && bytes.length-end<=65557 && u32(end)!==0x06054b50) end--;
  if (end<0 || bytes.length-end>65557 || end+22+u16(end+20)!==bytes.length) throw invalid();
  let at = u32(end+16);
  const decoder = new TextDecoder();
  for(let n=0;n<u16(end+10);n++) {
    if(at+46>end || u32(at)!==0x02014b50) throw invalid();
    const len=u16(at+28);
    if(decoder.decode(bytes.subarray(at+46,at+46+len))==='word/document.xml') {
      const offset=u32(at+42), size=u32(at+20), expected=u32(at+24), method=u16(at+10);
      if(offset+30>end || u32(offset)!==0x04034b50 || (u16(at+8)&1) || ![0,8].includes(method)) throw invalid();
      const start=offset+30+u16(offset+26)+u16(offset+28);
      if(start+size>at || expected>12*1024*1024) throw invalid();
      const data=file.slice(start,start+size).stream();
      const reader=(method===0?data:data.pipeThrough(new DecompressionStream('deflate-raw'))).getReader();
      const output=new Uint8Array(expected);
      let pos=0;
      while(true) {
        const {done,value}=await reader.read();
        if(done) break;
        if(pos+value.length>expected) { await reader.cancel(); throw invalid(); }
        output.set(value,pos); pos+=value.length;
      }
      if(pos!==expected) throw invalid();
      return decoder.decode(output);
    }
    at+=46+len+u16(at+30)+u16(at+32);
  }
  throw invalid();
}

export async function draftFileText(file: File): Promise<string> {
  let text: string;
  if (/\.pdf$/i.test(file.name)) {
    const {parseLocalPdf}=await import('./pdf');
    const result=await parseLocalPdf(file);
    text=result.pages.map(page=>page.text).join('\n\n');
  } else if (/\.docx$/i.test(file.name)) {
    const xml=await wordXml(file);
    if (/<!DOCTYPE/i.test(xml)) throw Error('不支持包含外部文档声明的 Word 文件。');
    const doc=new DOMParser().parseFromString(xml,'application/xml');
    if(doc.querySelector('parsererror') || doc.documentElement.localName!=='document') throw Error('Word 正文解析失败。');
    const ns=doc.documentElement.namespaceURI;
    text=Array.from(doc.getElementsByTagNameNS(ns,'p'),p=>Array.from(p.getElementsByTagNameNS(ns,'*'),el=>{
      if(el.localName==='t') return el.textContent ?? '';
      if(el.localName==='tab') return '\t';
      return ['br','cr'].includes(el.localName)?'\n':'';
    }).join('')).join('\n');
  } else throw Error('请选择 .docx 或 .pdf；旧版 .doc 请先另存为 .docx。');
  if(!text.trim()) throw Error('没有提取到正文，扫描件请先做 OCR。');
  if(text.length>300000) throw Error('正文超过 30 万字符，请分章节检查。');
  return text.trim();
}
