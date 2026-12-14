"use client";
import { useState, useTransition } from "react";
import { startMadhouseRepeatPassAction } from "@/app/club/join/actions";
import { beginMadhouseBalanceCardTopupAction } from "@/app/club/shop/actions";

type Option={id:string;name:string;price_minor:number;duration_days:number};
type Question={key:string;text:string};
export function MadhouseRepeatPassPurchase({organisationId,options,questions,screeningVersionId,declarationVersionId,renewalOnly=false,renewalDue=false}:{organisationId:string;options:Option[];questions:Question[];screeningVersionId:string;declarationVersionId:string;renewalOnly?:boolean;renewalDue?:boolean}){
  const [productId,setProductId]=useState(options[0]?.id??""); const [answers,setAnswers]=useState<Record<string,boolean|undefined>>({}); const [changed,setChanged]=useState<boolean>(); const [confirmed,setConfirmed]=useState(false); const [advice,setAdvice]=useState(false); const [error,setError]=useState(""); const [completed,setCompleted]=useState(false); const [pending,start]=useTransition();
  if((!renewalOnly&&!options.length)||!questions.length||!screeningVersionId||!declarationVersionId)return null;
  const submit=()=>start(async()=>{
    setError("");
    const response=await startMadhouseRepeatPassAction({organisationId,...(renewalOnly?{}:{productId}),idempotencyKey:crypto.randomUUID(),answers:answers as never,healthCircumstancesConfirmed:confirmed&&changed!==undefined,healthChanged:changed===true,adviceAcknowledged:advice,renewalOnly});
    if(response.ok&&response.url)window.location.assign(response.url);else if(response.ok){setCompleted(true);setError(response.message??"Your screening has been recorded.");}else setError(response.error);
  });
  const form=<><p>Answer privately. This original exercise readiness questionnaire is not the validated PAR-Q+ and does not provide medical clearance. If an answer raises a concern, seek appropriate medical advice before exercising.</p>
    {questions.map(question=><fieldset key={question.key} style={{marginBlock:"12px"}}><legend>{question.text}</legend>{([true,false] as const).map(value=><label key={String(value)} style={{marginInlineEnd:"18px"}}><input type="radio" name={question.key} checked={answers[question.key]===value} onChange={()=>setAnswers(current=>({...current,[question.key]:value}))}/>{value?"Yes":"No"}</label>)}</fieldset>)}
    <fieldset><legend>Have your health or circumstances changed since your last screening?</legend>{([true,false] as const).map(value=><label key={String(value)} style={{marginInlineEnd:"18px"}}><input type="radio" name="health-changed" checked={changed===value} onChange={()=>setChanged(value)}/>{value?"Yes":"No"}</label>)}</fieldset>
    <label style={{display:"block",marginBlock:"12px"}}><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/> I confirm these answers reflect my current circumstances, I will seek advice before exercising if needed, and I will stop and reassess if my health changes.</label>
    <label style={{display:"block",marginBlock:"12px"}}><input type="checkbox" checked={advice} onChange={event=>setAdvice(event.target.checked)}/> I understand that a concern identified by this screening may require appropriate medical advice before exercise; this does not constitute medical clearance.</label>
    <p>Your answers are used for this private screening and are not saved. The completion date and screening version are retained for renewal and audit.</p>
    {error?<p role={completed?"status":"alert"}>{error}</p>:null}<button className="primary" type="button" disabled={pending||completed||(!renewalOnly&&!productId)||Object.keys(answers).length!==questions.length||Object.values(answers).some(value=>value===undefined)||changed===undefined||!confirmed} onClick={submit}>{pending?"Saving securely…":renewalOnly?"Save private screening":"Continue to secure card payment"}</button></>;
  return renewalOnly?<details className="surface" open={renewalDue} style={{marginBlock:"20px",padding:"18px"}}><summary><strong>{renewalDue?"Annual exercise readiness screening due":"Update health screening"}</strong></summary><h3>Exercise readiness screening</h3>{form}</details>:<section className="surface" aria-labelledby="madhouse-repeat-passes-title" style={{marginBlock:"20px",padding:"18px"}}>
    <span className="eyebrow">MADHOUSE GYM</span><h2 id="madhouse-repeat-passes-title">Gym Passes</h2><p>Buy another Day Pass for £5 or Week Pass for £12 using your existing R12 account. No joining fee or new registration. Your pass begins after payment confirmation and cannot overlap existing paid access.</p>
    <label>Pass<select aria-label="Choose Madhouse pass" value={productId} onChange={event=>setProductId(event.target.value)}>{options.map(option=><option key={option.id} value={option.id}>{option.duration_days===1?"Day Pass · £5":"Week Pass · £12"}</option>)}</select></label><h3>Exercise readiness screening</h3>{form}
  </section>;
}

export function MadhouseBalanceCardTopup({organisationId,customerId}:{organisationId:string;customerId:string}){
 const [amount,setAmount]=useState(1000);const [message,setMessage]=useState("");const [pending,start]=useTransition();
 return <section className="surface" aria-labelledby="balance-topup-member-title" style={{marginBlock:"20px",padding:"18px"}}><h2 id="balance-topup-member-title">Madhouse Balance</h2><p>Top up by card. Card top-ups are held as Balance credit and do not count as shop sales; credit appears after Stripe confirms payment.</p><label>Top-up amount<select value={amount} onChange={event=>setAmount(Number(event.target.value))}>{[500,1000,2000,5000,10000].map(value=><option key={value} value={value}>£{(value/100).toFixed(2)}</option>)}</select></label><button type="button" className="primary" disabled={pending} onClick={()=>start(async()=>{setMessage("");const result=await beginMadhouseBalanceCardTopupAction({organisationId,customerId,amountMinor:amount,idempotencyKey:crypto.randomUUID()});if(result.ok)window.location.assign(result.url);else setMessage(result.error);})}>{pending?"Opening secure Checkout…":"Top up by card"}</button>{message?<p role="alert">{message}</p>:null}</section>;
}
