'use client';

// Payer-facing i18n for the public checkout pages (/pay/*, /payment-success,
// /pay-preview). Separate from the merchant portal dictionary in
// app/(merchant-portal)/i18n.tsx - these pages load no portal CSS and are seen
// by the merchant's customers, not the merchant. Shares the hb_lang storage
// key so one choice covers the whole domain in a given browser.

import { createContext, useContext, useEffect, useState } from 'react';

export type PayLang = 'en' | 'lt';

const en = {
  locale: 'en-GB',
  loading: 'Loading...',
  networkError: 'Network error',
  sessionError: 'Could not create payment session',
  redirecting: 'Redirecting...',
  // Method descriptions (names are brands and stay as-is)
  methodNames: {
    montonio_bank: 'Bank payment',
    montonio_wallet: 'Apple Pay / Google Pay',
    montonio_card: 'Card',
    esto: 'Pay in instalments or later',
  } as Record<string, string>,
  methodDescs: {
    montonio_bank: 'Pay directly from your bank account',
    montonio_wallet: 'One tap, no card details to type',
    montonio_card: 'Visa, Mastercard and more',
    esto: 'With ESTO: 3 equal instalments or within 30 days - no extra fees if you pay on time',
    pay_by_bank: 'Instant bank transfer',
    bacs: 'UK direct debit',
    card: 'Visa, Mastercard and more',
    google_pay: 'One-tap on Android & Chrome',
    apple_pay: 'One-tap on Apple devices',
    klarna: 'Pay in 3 interest-free instalments',
    afterpay: 'Pay in 4 instalments',
    bank_transfer: 'Manual bank transfer',
    sepa: 'EU direct debit',
    ideal: 'Netherlands instant bank payment',
    billie: 'B2B buy now pay later',
  } as Record<string, string>,
  pos: {
    title: 'In-person payment',
    invalidAmount: 'Please enter a valid amount',
    customerPays: (amount: string) => `Customer pays ${amount} (incl. processing fee)`,
    referencePlaceholder: 'Reference (optional)',
    payButton: '💳  Pay by Card / Apple Pay / Google Pay',
    showToCustomer: 'Show to customer',
    waiting: 'Waiting for the customer',
    tapInstruction: 'Have the customer tap their phone on the sticker, or scan this code',
    customerTotal: (amount: string) => `Customer pays ${amount}`,
    paid: 'Paid',
    paidAmount: (amount: string) => `${amount} received`,
    newPayment: 'New payment',
    cancel: 'Cancel',
    expired: 'Expired - enter the amount again',
    requestFailed: 'Could not start the payment',
  },
  notice: {
    title: 'Payment notice',
    intro: 'These invoices from earlier periods are still unpaid. Tick the ones you are paying - you can pay all of them in one payment.',
    colInvoice: 'Invoice',
    colDate: 'Date',
    colAmount: 'Amount',
    selected: 'Selected',
    fee: 'Payment fee',
    total: 'To pay',
    selectAll: 'Select all',
    selectNone: 'Clear',
    nothingSelected: 'Tick at least one invoice.',
    allPaid: 'Everything on this notice has been paid. Thank you.',
    notFound: 'This payment notice was not found.',
    stale: 'Some of these invoices were paid in the meantime - the list has been refreshed.',
    choose: 'Choose how to pay',
    for: 'For',
    viewInvoice: 'View invoice',
  },
  tap: {
    title: 'Pay at the counter',
    noRequest: 'The counter has not entered an amount yet',
    noRequestHint: 'Ask the cashier to enter the total, then tap again.',
    amountToPay: 'To pay',
    invoiceAmount: 'Amount',
    fee: 'Payment fee',
    total: 'Total',
    choose: 'Choose how to pay',
    notAccepting: 'This business cannot take payments yet.',
    expired: 'This amount is no longer valid. Ask the cashier to enter it again.',
    refresh: 'Refresh',
  },
  checkout: {
    payment: 'Payment',
    invoicePayment: 'Invoice payment',
    payTo: 'Pay to',
    payee: 'Payee',
    reference: 'Reference',
    optional: '(optional)',
    referencePlaceholder: 'e.g. INV-2024-001',
    bankWillShow: (purpose: string) => `Your bank will show: ${purpose}`,
    linkReferencePlaceholder: 'e.g. Invoice #1234',
    ticketsLabel: 'How many tickets',
    perTicket: (price: string) => `${price} per ticket`,
    seatsLeft: (n: number) => `${n} left`,
    buyerName: 'Your name and surname',
    buyerNameHint: 'Printed on the receipt, which is your ticket - the organiser checks it at the door.',
    buyerNameMissing: 'Please enter your name - it goes on the ticket.',
    payerName: 'Name and surname, or company name',
    payerNameMissing: 'Please enter your name or your company name.',
    payerHint: (m: string) => `Passed to ${m} with your payment, so they know who paid.`,
    buyerEmail: 'Email',
    buyerPhone: 'Phone number',
    buyerEmailMissing: 'Please enter a valid email address.',
    buyerPhoneMissing: 'Please enter a valid phone number.',
    buyerPhoneHint: 'Choose the country and type the number without the leading 0 or 8.',
    buyerPhoneLocalPrefix: 'Type the number without the leading 0 or 8 - the country code is added for you.',
    buyerEmailDisposable: 'Please use your own email address - the ticket is sent there, and temporary mailboxes are not accepted.',
    phoneCountry: 'Country code',
    notEnoughLeft: (n: number) => `Only ${n} left - choose fewer tickets.`,
    linkClosed: 'This link is no longer taking payments (sold out or closed).',
    notAcceptingYet: 'This business is not accepting payments yet. Please try again shortly.',
    howToPay: 'How would you like to pay?',
    pay: 'Pay',
    payAmount: (amount: string) => `Pay ${amount}`,
    soon: 'Soon',
    linkNotFound: 'Payment link not found.',
    linkUnavailable: 'Payment link unavailable',
    linkFetchError: 'Payment link not found',
    amountNotDetected: 'Amount not detected - enter manually',
    amount: 'Amount',
    sortCode: 'Sort Code',
    accountNumber: 'Account Number',
    // The payer is an ordinary person settling a bill, not a treasurer.
    // "IBAN" is the bank's word for it, and the row sits next to the amount
    // they are about to send.
    iban: 'Bank account number',
    ibanMismatch: (name: string) =>
      `⚠️ The bank account number on this invoice differs from ${name}'s registered account. Double-check before paying.`,
    feeIncluded: 'Totals include a small payment processing fee.',
    dropReading: 'Reading invoice…',
    dropDone: '✓ Invoice read - details filled in below',
    // Shown instead of dropDone when the amount did not come through, so the
    // box stops claiming the fields were filled while the line under it says
    // they were not (2026-10-06).
    dropDonePartial: '✓ Invoice read',
    dropTitle: '📄 Got the invoice? Drop the PDF here',
    dropSub: 'or click to choose the file - amount and reference fill in automatically',
    dropReadError: 'Could not read the invoice - please enter details below.',
    dropNoAmount: 'Amount not found in the invoice - please enter it below.',
    invoiceFound: (n: string) => `✓ Invoice ${n} found - amount filled from the invoice`,
    // ⚠️ Says it plainly, because the payment buttons are now hidden rather
    // than merely warned about: the old wording ("double-check before paying
    // again") assumed paying again was possible, which it is.
    invoicePaid: (n: string) => `✓ Invoice ${n} is already paid - there is nothing to pay. It may have been paid by someone else it was sent to.`,
    invoiceNothingToPay: (n: string) =>
      `Invoice ${n} leaves nothing to pay - it is settled by an earlier payment or credit. If you think that is wrong, contact the sender.`,
  },
  inbox: {
    emailTitle: 'Find your invoices',
    emailSub: (merchant: string) => `Enter the email address ${merchant} sent your invoice to and we will show what is waiting to be paid.`,
    emailSubGeneric: 'Enter the email address your invoices were sent to and we will show what is waiting to be paid.',
    emailLabel: 'Email address',
    sendCode: 'Send code',
    sending: 'Sending…',
    invalidEmail: 'Enter a valid email address, e.g. name@company.com.',
    noInvoices: 'No invoices found for this address. Check the address the invoice was sent to, or enter the invoice number instead.',
    rateLimited: 'Too many codes requested. Please wait a few minutes and try again.',
    unavailable: 'Something went wrong on our side. Please try again in a moment.',
    codeTitle: 'Check your inbox',
    codeSub: (email: string) => `We sent a 6-digit code to ${email}. It is valid for 10 minutes.`,
    codeLabel: 'Code',
    confirm: 'Confirm',
    confirming: 'Checking…',
    wrongCode: 'That code is wrong or has expired.',
    resend: 'Send a new code',
    changeEmail: 'Use a different address',
    listTitle: 'Your invoices',
    otherMerchants: 'Other companies',
    payInvoice: 'Pay',
    nothingToPay: 'Nothing to pay',
    paidOn: (date: string) => `Paid ${date}`,
    // ⚠️ "someone it was sent to" and never "the other person paid it": a
    // Montonio bank payment returns no payer identity at all (senderName and
    // senderIban both come back null), so naming who paid would be a claim the
    // product cannot stand behind. It exists because the row otherwise just
    // says "Paid" to a parent who did not pay it.
    paidBySomeoneElse: 'This invoice was sent to two people - one of you has paid it.',
    issuedOn: (date: string) => `Issued ${date}`,
    noneUnpaid: 'Nothing waiting to be paid.',
    notYou: 'Not you? Sign out',
    manualInstead: 'Know the invoice number? Enter it instead',
    backToInbox: 'Show my invoices instead',
    ledgerNote: 'Invoices appear here when the company sends a copy to HexaBee.',
  },
  successPage: {
    title: 'Payment successful',
    // Asked here and nowhere else: the payer has just succeeded and is holding
    // a receipt. The same line used to sit on the checkout page, where it
    // competed with the one action we wanted (2026-10-07).
    // The question itself lives in lib/mask-email.ts (LEAD_TEXT): it is stored
    // with the request as what the payer agreed to.
    leadTo: (email: string) => `We will write to ${email}.`,
    leadOther: 'Use another address',
    leadEmail: 'Your email',
    leadDone: 'Thank you. We will write to you soon.',
    leadBadEmail: 'Please check the email address.',
    leadFailed: 'That did not go through. Please try again.',
    referTitle: 'Know a business still waiting for bank transfers?',
    referBody: 'They can take payments the same way - nothing to install.',
    referShare: 'Share HexaBee',
    referCopied: 'Link copied',
    // ⚠️ First person, and deliberately so: the payer really did just pay, and
    // their own word is the only thing that stops a friend reading this as an
    // advert. Ends on a colon so the link reads as part of the sentence.
    // Approved wording, Gytis 2026-10-08.
    referShareText: 'I just paid an invoice through HexaBee - straight from my banking app, with no bank account number to retype. If you take transfers or payments, it works for you too:',
    sub: 'Your payment has been processed. The merchant will receive confirmation shortly.',
    loadingReceipt: 'Loading receipt details...',
    amount: 'Amount',
    invoiceAmount: 'Invoice amount',
    linkFee: 'Payment link fee',
    totalPaid: 'Total paid',
    paidTo: 'Paid to',
    feeNote: 'The payment link fee is a service charge received by the merchant together with the invoice amount. HexaBee does not receive funds from you.',
    date: 'Date',
    reference: 'Reference',
    invoiceNumber: 'Invoice no.',
    ticketCount: (n: number) => `Tickets, ${n}`,
    ticketHolder: 'Name on the tickets',
    payerName: 'Paid by',
    ticketEvent: 'Event',
    ticketWhen: 'When',
    ticketWhere: 'Where',
    ticketsPhone: (n: number) => n === 1 ? 'Download ticket' : `Download tickets (${n})`,
    ticketsPrint: 'Print version (A4)',
    ticketsNote: 'Show the QR code at the entrance. The tickets have also been sent to your email.',
    merchant: 'Merchant',
    status: 'Status',
    paid: 'Paid ✓',
    pending: 'Confirming…',
    notPaid: 'Not paid',
    pendingTitle: 'Confirming your payment',
    pendingSub: 'Waiting for your bank to confirm. This usually takes a few seconds.',
    failedTitle: 'Payment not completed',
    failedSub: 'The payment was cancelled or did not go through. No money has been taken.',
    tryAgain: 'Try again',
    generating: 'Generating PDF...',
    download: '⬇ Download Receipt',
    downloadFailed: 'The receipt could not be generated. Your payment went through - the details above are the confirmation, and the merchant has the payment.',
    unavailable: 'Receipt details unavailable.',
  },
  // The downloadable PDF. Separate from successPage because a printed document
  // says things a screen does not ("PAYMENT SUCCESSFUL" as a stamp, a filename),
  // and because ✓ is not in the embedded font - the PDF spells statuses out.
  receipt: {
    title: 'Payment receipt',
    statusPaid: 'PAYMENT SUCCESSFUL',
    statusLabel: 'Status',
    paid: 'Paid',
    amount: 'Amount',
    invoiceAmount: 'Invoice amount',
    linkFee: 'Payment link fee',
    totalPaid: 'Total paid',
    date: 'Date',
    paymentId: 'Payment ID',
    reference: 'Reference',
    invoiceNumber: 'Invoice no.',
    ticketCount: (n: number) => `Tickets, ${n}`,
    ticketHolder: 'Name on the tickets',
    ticketEvent: 'Event',
    ticketWhen: 'When',
    ticketWhere: 'Where',
    paidTo: 'Paid to',
    merchant: 'Merchant',
    companyCode: 'Company code',
    payerEmail: 'Payer email',
    payerName: 'Payer name',
    // {merchant} is replaced with the merchant's name.
    feeNote: 'The payment link fee is a service charge received by {merchant} together with the invoice amount. HexaBee does not receive funds from the payer.',
    theMerchant: 'the merchant',
    automated: 'This is an automated payment receipt generated by HexaBee.',
    filename: 'hexabee-receipt',
  },
  redirect: {
    label: 'PAYMENT UPDATE',
    successTitle: 'Payment initiated successfully',
    successSub: 'Your bank authorization has been completed. We are now waiting for final settlement confirmation.',
    failedTitle: 'Payment failed or was cancelled',
    failedSub: 'We could not complete this payment. Please return to the payment link and try again, or use another bank.',
    close: 'Close window',
  },
  preview: {
    noData: 'No invoice data found.',
    payThisInvoice: 'Pay this invoice',
    invoiceNo: 'Invoice #',
    purpose: 'Purpose',
    fillReference: 'Fill in your payment reference:',
    template: 'Template:',
    copyDetails: '⎘  Copy payment details',
    copiedDetails: '✅ Copied!',
    notOnHexabee: 'Your merchant isn\'t on HexaBee yet. Ask them to register:',
    registerLink: 'Register on HexaBee',
    copyPayTo: 'Pay to',
    copyAmount: 'Amount',
    copyReference: 'Reference',
  },
  claimPaid: {
    title: 'Already paid this invoice?',
    intro: 'If you have already paid it, let us know and the reminders will stop.',
    invoiceNo: 'Invoice',
    amount: 'Amount',
    payee: 'Issued by',
    confirm: 'Yes, I have already paid it',
    sending: 'Sending...',
    doneTitle: 'Thank you, that is noted',
    doneBody:
      'We have stopped the reminders for this invoice and told the sender it was paid. They will confirm it against their bank.',
    alreadyPaidTitle: 'This invoice is already settled',
    alreadyPaidBody: 'Nothing is owed and no further reminders will be sent.',
    claimedTitle: 'You have already told us',
    claimedBody: 'The reminders for this invoice have stopped.',
    notPaidYet: 'Not paid yet? You can pay it here',
    invalidTitle: 'This link is no longer valid',
    invalidBody:
      'It may have expired or already been used. If you received a reminder in error, simply reply to that email.',
    failed: 'Something went wrong. Please try again.',
  },
};

export type PayDict = typeof en;

const lt: PayDict = {
  locale: 'lt-LT',
  loading: 'Kraunasi...',
  networkError: 'Tinklo klaida',
  sessionError: 'Nepavyko sukurti mokėjimo sesijos',
  redirecting: 'Nukreipiama...',
  methodNames: {
    montonio_bank: 'Banko mokėjimas',
    montonio_wallet: 'Apple Pay / Google Pay',
    montonio_card: 'Kortelė',
    esto: 'Mokėti dalimis arba vėliau',
  } as Record<string, string>,
  methodDescs: {
    montonio_bank: 'Mokėkite tiesiai iš savo banko sąskaitos',
    montonio_wallet: 'Vienu palietimu, kortelės duomenų vesti nereikia',
    montonio_card: 'Visa, Mastercard ir kt.',
    esto: 'Su ESTO: 3 lygiomis dalimis arba per 30 dienų - be papildomų mokesčių, jei mokėsite laiku',
    pay_by_bank: 'Momentinis banko pavedimas',
    bacs: 'JK tiesioginis debetas',
    card: 'Visa, Mastercard ir kt.',
    google_pay: 'Vienu palietimu Android ir Chrome',
    apple_pay: 'Vienu palietimu Apple įrenginiuose',
    klarna: 'Mokėkite 3 dalimis be palūkanų',
    afterpay: 'Mokėkite 4 dalimis',
    bank_transfer: 'Rankinis banko pavedimas',
    sepa: 'ES tiesioginis debetas',
    ideal: 'Momentinis banko mokėjimas (Nyderlandai)',
    billie: '„Pirk dabar, mokėk vėliau" verslui',
  } as Record<string, string>,
  pos: {
    title: 'Mokėjimas vietoje',
    invalidAmount: 'Įveskite teisingą sumą',
    customerPays: (amount: string) => `Klientas moka ${amount} (su apdorojimo mokesčiu)`,
    referencePlaceholder: 'Paskirtis (nebūtina)',
    payButton: '💳  Mokėti kortele / Apple Pay / Google Pay',
    showToCustomer: 'Rodyti klientui',
    waiting: 'Laukiama kliento',
    tapInstruction: 'Paduokite klientui priglausti telefoną prie lipduko arba nuskaityti šį kodą',
    customerTotal: (amount: string) => `Klientas moka ${amount}`,
    paid: 'Apmokėta',
    paidAmount: (amount: string) => `Gauta ${amount}`,
    newPayment: 'Naujas mokėjimas',
    cancel: 'Atšaukti',
    expired: 'Laikas baigėsi - įveskite sumą iš naujo',
    requestFailed: 'Nepavyko pradėti mokėjimo',
  },
  notice: {
    title: 'Mokėjimo pranešimas',
    intro: 'Šios ankstesnių laikotarpių sąskaitos dar neapmokėtos. Pažymėkite, kurias mokate - visas galite apmokėti vienu mokėjimu.',
    colInvoice: 'Sąskaita',
    colDate: 'Data',
    colAmount: 'Suma',
    selected: 'Pažymėta',
    fee: 'Apmokėjimo mokestis',
    total: 'Mokėti',
    selectAll: 'Pažymėti visas',
    selectNone: 'Nuimti žymes',
    nothingSelected: 'Pažymėkite bent vieną sąskaitą.',
    allPaid: 'Visos šio pranešimo sąskaitos apmokėtos. Ačiū.',
    notFound: 'Mokėjimo pranešimas nerastas.',
    stale: 'Dalis sąskaitų ką tik buvo apmokėta - sąrašas atnaujintas.',
    choose: 'Pasirinkite, kaip mokėti',
    for: 'Mokėtojas',
    viewInvoice: 'Peržiūrėti sąskaitą',
  },
  tap: {
    title: 'Apmokėjimas vietoje',
    noRequest: 'Kasa dar neįvedė sumos',
    noRequestHint: 'Paprašykite darbuotojo įvesti sumą ir priglauskite telefoną dar kartą.',
    amountToPay: 'Mokėti',
    invoiceAmount: 'Suma',
    fee: 'Apmokėjimo mokestis',
    total: 'Iš viso',
    choose: 'Pasirinkite, kaip mokėti',
    notAccepting: 'Ši įmonė dar negali priimti mokėjimų.',
    expired: 'Ši suma nebegalioja. Paprašykite darbuotojo įvesti ją iš naujo.',
    refresh: 'Atnaujinti',
  },
  checkout: {
    payment: 'Mokėjimas',
    invoicePayment: 'Sąskaitos apmokėjimas',
    payTo: 'Gavėjas',
    payee: 'Gavėjas',
    reference: 'Paskirtis',
    optional: '(nebūtina)',
    referencePlaceholder: 'pvz., SF-2024-001',
    bankWillShow: (purpose: string) => `Banke matysis: ${purpose}`,
    linkReferencePlaceholder: 'pvz., Sąskaita #1234',
    ticketsLabel: 'Kiek bilietų',
    perTicket: (price: string) => `${price} už bilietą`,
    seatsLeft: (n: number) => `Liko vietų: ${n}`,
    buyerName: 'Jūsų vardas ir pavardė',
    buyerNameHint: 'Bus įrašytas kvite - jis ir yra Jūsų bilietas, organizatorius jį tikrins prie įėjimo.',
    buyerNameMissing: 'Įrašykite vardą ir pavardę - jie bus bilietuose.',
    payerName: 'Vardas, pavardė arba įmonės pavadinimas',
    payerNameMissing: 'Įrašykite vardą ir pavardę arba įmonės pavadinimą.',
    payerHint: (m: string) => `Kartu su mokėjimu perduodama gavėjui (${m}), kad žinotų, kas sumokėjo.`,
    buyerEmail: 'El. paštas',
    buyerPhone: 'Telefono numeris',
    buyerEmailMissing: 'Įrašykite teisingą el. pašto adresą.',
    buyerPhoneMissing: 'Įrašykite teisingą telefono numerį.',
    buyerPhoneHint: 'Pasirinkite šalį ir įrašykite numerį be 8 ar 0 priekyje, pvz. 612 34567.',
    buyerPhoneLocalPrefix: 'Įrašykite numerį be 8 ar 0 priekyje - šalies kodas pridedamas automatiškai.',
    buyerEmailDisposable: 'Įrašykite savo nuolatinį el. pašto adresą - bilietas siunčiamas ten, laikini adresai nepriimami.',
    phoneCountry: 'Šalies kodas',
    notEnoughLeft: (n: number) => `Liko tik ${n} - pasirinkite mažiau bilietų.`,
    linkClosed: 'Ši nuoroda nebepriima mokėjimų (vietos baigėsi arba ji uždaryta).',
    notAcceptingYet: 'Ši įmonė kol kas mokėjimų nepriima. Pabandykite kiek vėliau.',
    howToPay: 'Kaip norėtumėte mokėti?',
    pay: 'Mokėti',
    payAmount: (amount: string) => `Mokėti ${amount}`,
    soon: 'Netrukus',
    linkNotFound: 'Mokėjimo nuoroda nerasta.',
    linkUnavailable: 'Mokėjimo nuoroda nepasiekiama',
    linkFetchError: 'Mokėjimo nuoroda nerasta',
    amountNotDetected: 'Suma neaptikta - įveskite ranka',
    amount: 'Suma',
    sortCode: 'Sort code',
    accountNumber: 'Sąskaitos numeris',
    iban: 'Banko sąskaitos numeris',
    ibanMismatch: (name: string) =>
      `⚠️ Sąskaitoje nurodytas banko sąskaitos numeris skiriasi nuo registruoto „${name}" numerio. Prieš mokėdami patikrinkite.`,
    feeIncluded: 'Į sumas įskaičiuotas nedidelis mokėjimo apdorojimo mokestis.',
    dropReading: 'Skaitoma sąskaita…',
    dropDone: '✓ Sąskaita perskaityta - duomenys užpildyti žemiau',
    dropDonePartial: '✓ Sąskaita perskaityta',
    dropTitle: '📄 Turite sąskaitą? Įtempkite PDF čia',
    dropSub: 'arba spustelėkite ir pasirinkite failą - suma ir paskirtis užsipildys automatiškai',
    dropReadError: 'Nepavyko perskaityti sąskaitos - įveskite duomenis žemiau.',
    dropNoAmount: 'Sąskaitoje sumos rasti nepavyko - įveskite ją žemiau.',
    invoiceFound: (n: string) => `✓ Sąskaita ${n} rasta - suma užpildyta iš sąskaitos`,
    invoicePaid: (n: string) => `✓ Sąskaita ${n} jau apmokėta - mokėti nieko nereikia. Ją galėjo apmokėti kitas asmuo, kuriam ji buvo išsiųsta.`,
    invoiceNothingToPay: (n: string) =>
      `Pagal sąskaitą ${n} mokėti nieko nereikia - ji padengta ankstesniu mokėjimu arba permoka. Jei manote, kad tai klaida, susisiekite su siuntėju.`,
  },
  inbox: {
    emailTitle: 'Raskite savo sąskaitas',
    emailSub: (merchant: string) => `Įveskite el. paštą, kuriuo ${merchant} atsiuntė sąskaitą - parodysime, ką reikia apmokėti.`,
    emailSubGeneric: 'Įveskite el. paštą, kuriuo gaunate sąskaitas - parodysime, ką reikia apmokėti.',
    emailLabel: 'El. paštas',
    sendCode: 'Gauti kodą',
    sending: 'Siunčiama…',
    invalidEmail: 'Įveskite teisingą el. pašto adresą, pvz. vardas@imone.lt.',
    noInvoices: 'Šiam adresui sąskaitų nerasta. Patikrinkite, kokiu adresu sąskaita buvo atsiųsta, arba įveskite sąskaitos numerį.',
    rateLimited: 'Per daug kodų užklausų. Palaukite kelias minutes ir bandykite dar kartą.',
    unavailable: 'Kažkas nepavyko mūsų pusėje. Pabandykite po akimirkos.',
    codeTitle: 'Patikrinkite paštą',
    codeSub: (email: string) => `Išsiuntėme 6 skaitmenų kodą į ${email}. Galioja 10 minučių.`,
    codeLabel: 'Kodas',
    confirm: 'Patvirtinti',
    confirming: 'Tikrinama…',
    wrongCode: 'Kodas neteisingas arba nebegalioja.',
    resend: 'Siųsti naują kodą',
    changeEmail: 'Naudoti kitą adresą',
    listTitle: 'Jūsų sąskaitos',
    otherMerchants: 'Kitos įmonės',
    payInvoice: 'Apmokėti',
    nothingToPay: 'Mokėti nereikia',
    paidOn: (date: string) => `Apmokėta ${date}`,
    paidBySomeoneElse: 'Ši sąskaita buvo išsiųsta dviem asmenims - vienas iš Jūsų ją jau apmokėjo.',
    issuedOn: (date: string) => `Išrašyta ${date}`,
    noneUnpaid: 'Neapmokėtų sąskaitų nėra.',
    notYou: 'Ne jūs? Atsijungti',
    manualInstead: 'Žinote sąskaitos numerį? Įveskite jį',
    backToInbox: 'Rodyti mano sąskaitas',
    ledgerNote: 'Sąskaitos čia atsiranda, kai įmonė siunčia jų kopiją į HexaBee.',
  },
  successPage: {
    title: 'Mokėjimas sėkmingas',
    leadTo: (email: string) => `Rašysime adresu ${email}.`,
    leadOther: 'Kitas adresas',
    leadEmail: 'Jūsų el. paštas',
    leadDone: 'Ačiū. Netrukus parašysime.',
    leadBadEmail: 'Patikrinkite el. pašto adresą.',
    leadFailed: 'Nepavyko. Bandykite dar kartą.',
    referTitle: 'Žinote verslą, kuris vis dar laukia pavedimų?',
    referBody: 'Jie gali priimti mokėjimus lygiai taip pat - nieko diegti nereikia.',
    referShare: 'Pasidalinti',
    referCopied: 'Nuoroda nukopijuota',
    referShareText: 'Ką tik apmokėjau sąskaitą per HexaBee - tiesiai banko programėlėje, be banko sąskaitos numerio perrašinėjimo. Jei priimate pavedimus ar mokėjimus, veiks ir jums:',
    sub: 'Jūsų mokėjimas apdorotas. Pardavėjas netrukus gaus patvirtinimą.',
    loadingReceipt: 'Kraunami kvito duomenys...',
    amount: 'Suma',
    invoiceAmount: 'Sąskaitos suma',
    linkFee: 'Apmokėjimo per nuorodą mokestis',
    totalPaid: 'Iš viso sumokėta',
    paidTo: 'Gavėjas',
    feeNote: 'Apmokėjimo per nuorodą mokestis yra paslaugos mokestis, kurį kartu su sąskaitos suma gauna pardavėjas. HexaBee lėšų iš Jūsų negauna.',
    date: 'Data',
    reference: 'Paskirtis',
    invoiceNumber: 'Sąskaitos nr.',
    ticketCount: (n: number) => `Bilietai, ${n} vnt.`,
    ticketHolder: 'Bilietų savininkas',
    payerName: 'Mokėtojas',
    ticketEvent: 'Renginys',
    ticketWhen: 'Kada',
    ticketWhere: 'Kur',
    ticketsPhone: (n: number) => n === 1 ? 'Atsisiųsti bilietą' : `Atsisiųsti bilietus (${n})`,
    ticketsPrint: 'Spausdinimui (A4)',
    ticketsNote: 'Prie įėjimo parodykite QR kodą. Bilietus taip pat išsiuntėme jūsų el. paštu.',
    merchant: 'Pardavėjas',
    status: 'Būsena',
    paid: 'Apmokėta ✓',
    pending: 'Tvirtinama…',
    notPaid: 'Neapmokėta',
    pendingTitle: 'Tvirtinamas jūsų mokėjimas',
    pendingSub: 'Laukiame jūsų banko patvirtinimo. Paprastai tai užtrunka kelias sekundes.',
    failedTitle: 'Mokėjimas neužbaigtas',
    failedSub: 'Mokėjimas buvo atšauktas arba nepavyko. Pinigai nenuskaityti.',
    tryAgain: 'Bandyti dar kartą',
    generating: 'Generuojamas PDF...',
    download: '⬇ Atsisiųsti kvitą',
    downloadFailed: 'Kvito sugeneruoti nepavyko. Mokėjimas įvyko - aukščiau esantys duomenys yra patvirtinimas, o pardavėjas mokėjimą gavo.',
    unavailable: 'Kvito duomenys nepasiekiami.',
  },
  receipt: {
    title: 'Mokėjimo kvitas',
    statusPaid: 'MOKĖJIMAS SĖKMINGAS',
    statusLabel: 'Būsena',
    paid: 'Apmokėta',
    amount: 'Suma',
    invoiceAmount: 'Sąskaitos suma',
    linkFee: 'Apmokėjimo per nuorodą mokestis',
    totalPaid: 'Iš viso sumokėta',
    date: 'Data',
    paymentId: 'Mokėjimo ID',
    reference: 'Paskirtis',
    invoiceNumber: 'Sąskaitos nr.',
    ticketCount: (n: number) => `Bilietai, ${n} vnt.`,
    ticketHolder: 'Bilietų savininkas',
    ticketEvent: 'Renginys',
    ticketWhen: 'Kada',
    ticketWhere: 'Kur',
    paidTo: 'Gavėjas',
    merchant: 'Pardavėjas',
    companyCode: 'Įmonės kodas',
    payerEmail: 'Mokėtojo el. paštas',
    payerName: 'Mokėtojas',
    feeNote: 'Apmokėjimo per nuorodą mokestis yra paslaugos mokestis, kurį kartu su sąskaitos suma gauna {merchant}. HexaBee lėšų iš mokėtojo negauna.',
    theMerchant: 'pardavėjas',
    automated: 'Tai automatiškai HexaBee sugeneruotas mokėjimo kvitas.',
    filename: 'hexabee-kvitas',
  },
  redirect: {
    label: 'MOKĖJIMO BŪSENA',
    successTitle: 'Mokėjimas sėkmingai inicijuotas',
    successSub: 'Banko autorizacija baigta. Laukiame galutinio atsiskaitymo patvirtinimo.',
    failedTitle: 'Mokėjimas nepavyko arba buvo atšauktas',
    failedSub: 'Nepavyko užbaigti šio mokėjimo. Grįžkite į mokėjimo nuorodą ir bandykite dar kartą arba pasirinkite kitą banką.',
    close: 'Uždaryti langą',
  },
  preview: {
    noData: 'Sąskaitos duomenų nerasta.',
    payThisInvoice: 'Apmokėkite šią sąskaitą',
    invoiceNo: 'Sąskaitos nr.',
    purpose: 'Paskirtis',
    fillReference: 'Įveskite mokėjimo paskirtį:',
    template: 'Šablonas:',
    copyDetails: '⎘  Kopijuoti mokėjimo duomenis',
    copiedDetails: '✅ Nukopijuota!',
    notOnHexabee: 'Jūsų pardavėjas dar nenaudoja HexaBee. Pakvieskite jį registruotis:',
    registerLink: 'Registruotis HexaBee',
    copyPayTo: 'Gavėjas',
    copyAmount: 'Suma',
    copyReference: 'Paskirtis',
  },
  claimPaid: {
    title: 'Šią sąskaitą jau apmokėjote?',
    intro: 'Jei jau apmokėjote, praneškite mums ir priminimų nebesiųsime.',
    invoiceNo: 'Sąskaita',
    amount: 'Suma',
    payee: 'Išrašė',
    confirm: 'Taip, jau apmokėjau',
    sending: 'Siunčiama...',
    doneTitle: 'Ačiū, užfiksavome',
    doneBody:
      'Priminimų dėl šios sąskaitos nebesiųsime, o siuntėjui pranešėme, kad ji apmokėta. Jis tai patikrins savo banko išraše.',
    alreadyPaidTitle: 'Ši sąskaita jau apmokėta',
    alreadyPaidBody: 'Skolos nėra, daugiau priminimų nebus.',
    claimedTitle: 'Jūs mums jau pranešėte',
    claimedBody: 'Priminimai dėl šios sąskaitos sustabdyti.',
    notPaidYet: 'Dar neapmokėjote? Galite tai padaryti čia',
    invalidTitle: 'Ši nuoroda nebegalioja',
    invalidBody:
      'Gali būti, kad ji pasibaigusi arba jau panaudota. Jei priminimą gavote per klaidą, tiesiog atsakykite į tą laišką.',
    failed: 'Kažkas nepavyko. Bandykite dar kartą.',
  },
};

const translations: Record<PayLang, PayDict> = { en, lt };

const STORAGE_KEY = 'hb_lang';

const PayLangContext = createContext<{ lang: PayLang; setLang: (l: PayLang) => void }>({
  lang: 'en',
  setLang: () => {},
});

export function PayLangProvider({ children }: { children: React.ReactNode }) {
  // Render 'en' on server and first client paint (hydration-safe), then apply
  // the stored/browser preference. Lithuanian browsers default to LT.
  const [lang, setLangState] = useState<PayLang>('en');

  useEffect(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored === 'lt' || stored === 'en') setLangState(stored);
      else if (navigator.language?.toLowerCase().startsWith('lt')) setLangState('lt');
    } catch { /* localStorage unavailable - stay on default */ }
  }, []);

  // The root layout hardcodes <html lang="en">, and the Montonio checkout takes
  // its language from that attribute - so every Lithuanian payer was handed an
  // English bank-selection page. Keep the attribute in step with the toggle.
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  function setLang(l: PayLang) {
    setLangState(l);
    try { localStorage.setItem(STORAGE_KEY, l); } catch { /* ignore */ }
  }

  return <PayLangContext.Provider value={{ lang, setLang }}>{children}</PayLangContext.Provider>;
}

export function usePayLang(): { lang: PayLang; setLang: (l: PayLang) => void; t: PayDict } {
  const { lang, setLang } = useContext(PayLangContext);
  return { lang, setLang, t: translations[lang] };
}

/** Small EN | LT switcher - self-styled, the public pages load no portal CSS. */
export function PayLangToggle({ style }: { style?: React.CSSProperties }) {
  const { lang, setLang } = usePayLang();
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4, ...style }}>
      {(['en', 'lt'] as const).map(l => (
        <button
          key={l}
          type="button"
          onClick={() => setLang(l)}
          aria-pressed={lang === l}
          style={{
            padding: '3px 9px',
            borderRadius: 999,
            border: '1px solid var(--border)',
            background: lang === l ? 'var(--brand)' : 'transparent',
            color: lang === l ? '#111' : 'var(--muted)',
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
