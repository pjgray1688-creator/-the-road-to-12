"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startMadhouseRepeatPassAction } from "@/app/club/join/actions";
import { beginMadhouseBalanceCardTopupAction } from "@/app/club/shop/actions";
import type { ReadinessAnswer } from "@/lib/madhouse-health-screening-content";
import { parseMadhouseScreeningAnswers } from "@/lib/madhouse-screening-submission";
import styles from "./madhouse-repeat-pass-purchase.module.css";

type Option={id:string;name:string;price_minor:number;duration_days:number};
type Question={key:string;text:string};
const answerChoices: ReadinessAnswer[] = ["yes", "no", "unsure"];
const answerLabels: Record<ReadinessAnswer,string> = { yes: "Yes", no: "No", unsure: "Unsure" };

export function MadhouseRepeatPassPurchase({organisationId,options,questions,screeningVersionId,declarationVersionId,renewalOnly=false,renewalDue=false}:{organisationId:string;options:Option[];questions:Question[];screeningVersionId:string;declarationVersionId:string;renewalOnly?:boolean;renewalDue?:boolean}){
  const router=useRouter();
  const [productId,setProductId]=useState(options[0]?.id??"");
  const [answers,setAnswers]=useState<Record<string,ReadinessAnswer|undefined>>({});
  const [changed,setChanged]=useState<boolean>(); const [confirmed,setConfirmed]=useState(false); const [advice,setAdvice]=useState(false); const [error,setError]=useState(""); const [completed,setCompleted]=useState(false); const [pending,start]=useTransition();
  const idempotencyKey=useRef<string|undefined>(undefined);
  if((!renewalOnly&&!options.length)||!questions.length||!screeningVersionId||!declarationVersionId)return null;
  const parsedAnswers=parseMadhouseScreeningAnswers(answers);
  if(completed)return <section className={`surface ${styles.completed}`} aria-live="polite"><strong>Screening saved</strong><p>Your updated exercise readiness screening is recorded privately.</p></section>;
  const submit=()=>start(async()=>{
    if(!parsedAnswers)return;
    setError("");
    idempotencyKey.current??=crypto.randomUUID();
    const response=await startMadhouseRepeatPassAction({organisationId,...(renewalOnly?{}:{productId}),idempotencyKey:idempotencyKey.current,answers:parsedAnswers,healthCircumstancesConfirmed:confirmed&&changed!==undefined,healthChanged:changed===true,adviceAcknowledged:advice,renewalOnly});
    if(response.ok&&response.url)window.location.assign(response.url);else if(response.ok){setCompleted(true);setError(response.message??"Your screening has been recorded.");router.refresh();}else setError(response.error);
  });
  const form=<div className={styles.form}>
    <p>Answer privately. This original exercise readiness questionnaire is not the validated PAR-Q+ and does not provide medical clearance. If an answer raises a concern, seek appropriate medical advice before exercising.</p>
    <div className={styles.questions}>{questions.map(question=><fieldset key={question.key} className={styles.question}><legend>{question.text}</legend><div className={styles.options}>{answerChoices.map(value=><label className={`${styles.option}${answers[question.key]===value?` ${styles.selected}`:""}`} key={value}><input type="radio" name={`screening-${question.key}`} value={value} checked={answers[question.key]===value} onChange={()=>setAnswers(current=>({...current,[question.key]:value}))}/><span>{answerLabels[value]}</span></label>)}</div></fieldset>)}</div>
    <fieldset className={styles.question}><legend>Have your health or circumstances changed since your last screening?</legend><div className={styles.options}>{([true,false] as const).map(value=><label className={`${styles.option}${changed===value?` ${styles.selected}`:""}`} key={String(value)}><input type="radio" name="health-changed" checked={changed===value} onChange={()=>setChanged(value)}/><span>{value?"Yes":"No"}</span></label>)}</div></fieldset>
    <label className={styles.checkbox}><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/> <span>I confirm these answers reflect my current circumstances, I will seek advice before exercising if needed, and I will stop and reassess if my health changes.</span></label>
    <label className={styles.checkbox}><input type="checkbox" checked={advice} onChange={event=>setAdvice(event.target.checked)}/> <span>I understand that a concern identified by this screening may require appropriate medical advice before exercise; this does not constitute medical clearance.</span></label>
    <p className={styles.privacy}>Your answers are used for this private screening and are not saved. The completion date and screening version are retained for renewal and audit.</p>
    {error?<p role={completed?"status":"alert"} className={completed?styles.success:styles.error}>{error}</p>:null}
    <button className="primary" type="button" disabled={pending||completed||(!renewalOnly&&!productId)||!parsedAnswers||changed===undefined||!confirmed} onClick={submit}>{pending?"Saving securely…":renewalOnly?"Save private screening":"Continue to secure card payment"}</button>
  </div>;
  return renewalOnly?<details className={`surface ${styles.renewal}`} open={renewalDue}>
    <summary><strong>{renewalDue?"Annual exercise readiness screening due":"Update health screening"}</strong></summary><h3>Exercise readiness screening</h3>{form}
  </details>:<section className={`surface ${styles.card}`} aria-labelledby="madhouse-repeat-passes-title">
    <h2 id="madhouse-repeat-passes-title">Gym Passes</h2><p>Buy another Day Pass for £5 or Week Pass for £12 using your existing R12 account. No joining fee or new registration. Your pass begins after payment confirmation and cannot overlap existing paid access.</p>
    <label className={styles.passChoice}>Pass<select aria-label="Choose Madhouse pass" value={productId} onChange={event=>setProductId(event.target.value)}>{options.map(option=><option key={option.id} value={option.id}>{option.duration_days===1?"Day Pass · £5":"Week Pass · £12"}</option>)}</select></label><h3>Exercise readiness screening</h3>{form}
  </section>;
}

export function MadhouseBalanceCardTopup({organisationId,customerId}:{organisationId:string;customerId:string}){
 const [amount,setAmount]=useState(1000);const [message,setMessage]=useState("");const [pending,start]=useTransition();
 return <section className="surface" aria-labelledby="balance-topup-member-title" style={{marginBlock:"20px",padding:"18px"}}><h2 id="balance-topup-member-title">Madhouse Balance</h2><p>Top up by card. Card top-ups are held as Balance credit and do not count as shop sales; credit appears after Stripe confirms payment.</p><label>Top-up amount<select value={amount} onChange={event=>setAmount(Number(event.target.value))}>{[500,1000,2000,5000,10000].map(value=><option key={value} value={value}>£{(value/100).toFixed(2)}</option>)}</select></label><button type="button" className="primary" disabled={pending} onClick={()=>start(async()=>{setMessage("");const result=await beginMadhouseBalanceCardTopupAction({organisationId,customerId,amountMinor:amount,idempotencyKey:crypto.randomUUID()});if(result.ok)window.location.assign(result.url);else setMessage(result.error);})}>{pending?"Opening secure Checkout…":"Top up by card"}</button>{message?<p role="alert">{message}</p>:null}</section>;
}
