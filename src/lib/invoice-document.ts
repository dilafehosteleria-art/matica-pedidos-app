import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";

export type InvoiceDocument = {
  number: string; date: string; name: string; nif: string; address: string; city: string;
  period: string; reference?:string; comment?: string; payment: string; test: boolean; priceIncludesVat?: boolean;
  lines: { code: string; concept: string; quantity?: number; unit?: number; subtotal: number; rate: number; gross: number }[];
  base: number; tax: number; rate: number; gross: number;
};

const ink = rgb(.13,.18,.27), muted = rgb(.30,.36,.45), rule = rgb(.61,.67,.75), fill = rgb(.90,.93,.96);
const currency = new Intl.NumberFormat("es-ES", {style:"currency",currency:"EUR",minimumFractionDigits:2});
const money = (n: number) => currency.format(n).replace(/\s/g," ");
const safe = (text: string) => text.replace(/\s+/g," ").replace(/[^\u0020-\u007e\u00a0-\u00ff€–—·ºª’“”]/g,"?").trim();

function wrap(value: string, width: number, font: PDFFont, size: number) {
  const out: string[] = []; let line = "";
  for (const word of safe(value).split(" ")) {
    if (line && font.widthOfTextAtSize(line + " " + word, size) <= width) { line += " " + word; continue; }
    if (line) out.push(line);
    line = "";
    for (const c of word) {
      if (line && font.widthOfTextAtSize(line + c,size) > width) { out.push(line); line = ""; }
      line += c;
    }
  }
  if (line) out.push(line);
  return out;
}

export async function buildInvoicePdf(d: InvoiceDocument) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(d.test ? "Factura de prueba · No emitida" : "Factura " + d.number);
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const x = 42, right = 553, width = right-x, h=841.89;
  const cols=[45,181,54,57,60,37,77];
  const headers=["Código","Artículo","Unidades", d.priceIncludesVat ? "P. un. IVA incl." : "Precio un.","Subtotal","IVA","Total con IVA"];
  const lines=d.lines.map(l=>({l,concept:wrap(l.concept,cols[1]-10,normal,9)}));
  const chunks=Array.from({length:Math.max(1, Math.ceil(lines.length/10))},(_,i)=>lines.slice(i*10,i*10+10));
  chunks.forEach((batch,index)=>{
    const page=pdf.addPage([595.28,h]);
    function draw(text:string, dx:number, y:number, size=9, font=normal, color=ink) {
      if(text) page.drawText(safe(text),{x:dx,y:h-y,font,size,color});
    }
    function edge(dx:number, y:number, w:number, ht:number, shade=false) {
      page.drawRectangle({x:dx,y:h-y-ht,width:w,height:ht,borderColor:rule,borderWidth:.55,...shade&&{color:fill}});
    }
    function label(value:string, dx:number,y:number,w:number, alignRight=false, font=normal) {
      const t=safe(value); let s=9;
      while(s>6 && font.widthOfTextAtSize(t,s)>w-10) s-=.25;
      draw(t,alignRight?dx+w-5-font.widthOfTextAtSize(t,s):dx+5,y,s,font);
    }
    draw("FACTURA",x,75,30,bold);
    if(d.test) draw("PRUEBA · NO EMITIDA",x,99,10,bold,rgb(.65,.24,.05));
    draw("DILAFE HOSTELERIA, S.L.",346,70,11,bold);
    draw("Ave. de la Industria 37",346,88,10); draw("28108, Alcobendas, Madrid",346,104,10);
    draw("NIF  B87896429",346,122,10,bold);
    draw("Número:",x,132,10,bold); draw(d.number || "Sin asignar",124,132,10);
    draw("Fecha:",x,154,10,bold); draw(d.date,124,154,10);
    const customer = [["Cliente:",d.name],["Domicilio:",d.address],["Ciudad:",d.city],["N.I.F.:",d.nif]];
    if(d.reference) draw("Referencia del registro: "+d.reference,x,172,9,bold);
    draw(d.period,x,d.reference?186:174,9);
    const top=d.reference?202:190;
    let yc=top+22;
    const wrapped=custRows();
    function custRows(){return customer.map(([k,v])=>({k,values:wrap(v,229,normal,9)}));}
    const comment=(d.comment||"").split("\n").flatMap(line=>line?wrap(line,width-331,normal,9):[""]);
    const custHeight=Math.max(102,wrapped.reduce((acc,r)=>acc+Math.max(1,r.values.length)*12+7,0)+16,39+comment.length*12);
    edge(x,top,310,custHeight); edge(x+310,top,width-310,custHeight);
    for(const row of wrapped){
      draw(row.k,x+10,yc,9,bold);
      row.values.forEach((v,i)=>draw(v,x+70,yc+i*12));
      yc+=Math.max(1,row.values.length)*12+7;
    }
    draw("Comentarios",x+320,top+22,9,bold);
    comment.forEach((v,i)=>draw(v,x+320,top+42+i*12));
    let y=top+custHeight+29, cx=x;
    headers.forEach((v,i)=>{edge(cx,y,cols[i],23,true);label(v,cx,y+15,cols[i],false,bold);cx+=cols[i];});
    y+=23;
    const minGridEnd=y+208;
    for(const {l,concept} of batch){
      let xx=x, ht=Math.max(17,concept.length*11+6);
      const values=[l.code,"",l.quantity?.toString()??"",l.unit===undefined?"":money(l.unit),money(l.subtotal),Math.round(l.rate*100)+" %",money(l.gross)];
      values.forEach((v,i)=>{edge(xx,y,cols[i],ht);if(i===1) concept.forEach((s,j)=>draw(s,xx+5,y+12+j*11));else label(v,xx,y+12,cols[i],i>=2);xx+=cols[i];});
      y+=ht;
    }
    while(y<minGridEnd-1){let xx=x, ht=Math.min(16,minGridEnd-y);for(const w of cols){edge(xx,y,w,ht);xx+=w;}y+=ht;}
    if(index===chunks.length-1){
      y+=14; edge(x,y,244,126);
      draw("Forma de pago",x+10,y+19,10,bold);
      wrap(d.payment,220,normal,9).forEach((v,i)=>draw(v,x+10,y+42+14*i));
      const totalRows=[["Subtotal",money(d.base)],["Entrega a cuenta",""],["Base imponible",money(d.base)],["I.V.A. "+Math.round(d.rate*100)+" %",money(d.tax)],["Recargo de equivalencia",money(0)],["TOTAL FACTURA",money(d.gross)]];
      totalRows.forEach(([k,v],i)=>{const ry=y+21*i;edge(x+263,ry,width-263,21,i===5);draw(k,x+273,ry+14,9,i===5||i===2?bold:normal);label(v,x+425,ry+14,right-x-425,true,i===5||i===2?bold:normal);});
      if(d.test) draw("Vista previa. Este documento no es una factura emitida.",x,Math.min(y+155,815),8,normal,muted);
    }
    if(chunks.length>1) label(`${index+1} / ${chunks.length}`,right-50,818,50,true);
  });
  return pdf.save();
}
