import {customerValid, type InvoiceCustomer} from "./manual-invoice";
import type {RegisterRow} from "./invoice-register";

export type DraftFields = {
  customer: InvoiceCustomer; issueDate: string; period: string; override: string | null;
  total: string; vat: string; comment: string; secondOn: boolean; secondOverride: string | null; secondTotal: string;
};
export type RegisterDraft = {row:RegisterRow;customer:InvoiceCustomer;fields:DraftFields|null};
const namespace="matica:invoice-register:draft:v1:";
export async function registerDraftKey(secret:string){
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(namespace+secret));
  return crypto.subtle.importKey("raw",digest,"AES-GCM",false,["encrypt","decrypt"]);
}
const encode=(value:string)=>new TextEncoder().encode(value);
const toBase64=(value:Uint8Array)=>btoa(Array.from(value,c=>String.fromCharCode(c)).join(""));
const fromBase64=(value:string)=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
export async function readRegisterDraft(key:CryptoKey,ref:string,customer:InvoiceCustomer) {
  const name=namespace+ref, value=localStorage.getItem(name);
  if(!value) return null;
  const [iv,content]=value.split(".");
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:fromBase64(iv),additionalData:encode(name)},key,fromBase64(content));
  const data=JSON.parse(new TextDecoder().decode(plain)) as DraftFields;
  if(!customerValid(data.customer)||data.customer.id!==customer.id) return null;
  return data;
}
export async function saveRegisterDraft(key:CryptoKey,ref:string,draft:DraftFields){
  const name=namespace+ref,iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encode(name)},key,encode(JSON.stringify(draft)));
  localStorage.setItem(name,toBase64(iv)+"."+toBase64(new Uint8Array(encrypted)));
}
