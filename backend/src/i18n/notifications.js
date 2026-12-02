/**
 * Notification texts in English and Arabic. Services call notify(userId, type, params, data);
 * the text is rendered in the recipient's language. Params hold raw values (EGP numbers,
 * YYYY-MM-DD dates, HH:MM times) and are formatted per language here.
 */

const LOCALES = { en: 'en-GB', ar: 'ar-EG' };

export function money(lang, egp) {
  const n = Number(egp);
  const digits = Number.isInteger(n) ? 0 : 2;
  const s = n.toLocaleString(LOCALES[lang], { minimumFractionDigits: digits, maximumFractionDigits: 2 });
  return lang === 'ar' ? `${s} ج.م` : `EGP ${s}`;
}

export function date(lang, iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString(LOCALES[lang], { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export function time(lang, hhmm) {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(2026, 0, 1, h, m)).toLocaleTimeString(LOCALES[lang], { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' });
}

const SUPPORT_TOPICS = {
  en: { ride: 'a ride', lost_item: 'a lost item', payment: 'payment or wallet', safety: 'safety', account: 'their account', other: 'something else' },
  ar: { ride: 'رحلة', lost_item: 'شيء مفقود', payment: 'الدفع أو المحفظة', safety: 'السلامة', account: 'حسابه', other: 'موضوع آخر' },
};

const seat = (lang, s) => (lang === 'ar' ? (s === 'front' ? 'المقعد الأمامي' : 'المقعد الخلفي') : s === 'front' ? 'front seat' : 'rear seat');

const CLOSED_REASONS = {
  matched_elsewhere: { en: 'This passenger has been matched with someone else.', ar: 'تم توفيق هذا الراكب مع شخص آخر.' },
  request_changed: { en: 'The passenger changed their pickup. You can ask again.', ar: 'غيّر الراكب طريقة ركوبه. يمكنك إرسال طلب جديد.' },
  withdrawn: { en: 'A passenger withdrew their request to share your ride.', ar: 'سحب أحد الركاب طلب مشاركة رحلتك.' },
  request_cancelled: { en: 'The other passenger cancelled their ride request.', ar: 'ألغى الراكب الآخر طلب رحلته.' },
  checkpoint_unavailable: { en: 'The proposed meeting point is no longer available. Please send a new request.', ar: 'نقطة التجمع المقترحة لم تعد متاحة. من فضلك أرسل طلبًا جديدًا.' },
};

const SKIP_REASONS = {
  OVERLAPPING_REQUEST: { en: 'you already have a ride close to that time', ar: 'لديك رحلة أخرى قريبة من هذا الموعد' },
  NOT_VERIFIED: { en: 'your account is not verified', ar: 'حسابك غير موثق' },
  OUTSTANDING_BALANCE: { en: 'you have an unpaid balance', ar: 'عليك رصيد مستحق غير مدفوع' },
  LEGAL_ACCEPTANCE_REQUIRED: { en: 'you need to accept the updated Terms first', ar: 'يجب أن توافق على الشروط المحدثة أولًا' },
  TOO_SOON: { en: 'it is less than 12 hours away', ar: 'متبقٍ عليها أقل من ١٢ ساعة' },
};

/** type → { en(p), ar(p) } returning { title, body } */
const DAYS = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  ar: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
};
const days = (lang, list) => (list ?? []).map((d) => DAYS[lang][d]).join(lang === 'ar' ? '، ' : ', ');

export const TEMPLATES = {
  match_request_received: {
    en: (p) => ({ title: 'A passenger wants to share your ride', body: `Meet at ${p.checkpoint} · arriving ${date('en', p.date)} ${time('en', p.time)} · you would each pay ${money('en', p.share)}. Accept or decline.` }),
    ar: (p) => ({ title: 'راكب يريد مشاركة رحلتك', body: `نقطة التجمع: ${p.checkpoint} · الوصول ${date('ar', p.date)} ${time('ar', p.time)} · سيدفع كل منكما ${money('ar', p.share)}. اقبل أو ارفض.` }),
  },
  match_request_accepted: {
    en: () => ({ title: 'Join request accepted', body: 'The passenger accepted your request to share the ride.' }),
    ar: () => ({ title: 'تم قبول طلب الانضمام', body: 'وافق الراكب على مشاركة الرحلة معك.' }),
  },
  match_request_rejected: {
    en: () => ({ title: 'Join request declined', body: 'The passenger declined your request. Your ride request is still open — try another match.' }),
    ar: () => ({ title: 'تم رفض طلب الانضمام', body: 'رفض الراكب طلبك. طلب رحلتك ما زال مفتوحًا — جرّب راكبًا آخر.' }),
  },
  match_request_closed: {
    en: (p) => ({ title: 'Join request closed', body: CLOSED_REASONS[p.reason]?.en ?? 'This join request is closed.' }),
    ar: (p) => ({ title: 'تم إغلاق طلب الانضمام', body: CLOSED_REASONS[p.reason]?.ar ?? 'تم إغلاق طلب الانضمام.' }),
  },
  passengers_matched: {
    en: (p) => ({ title: 'You have a ride partner!', body: `Meet at ${p.checkpoint} on ${date('en', p.date)}, pickup at ${time('en', p.time)}. Your seat: ${seat('en', p.seat)}. Your share: ${money('en', p.share)}. Now finding a driver.` }),
    ar: (p) => ({ title: 'وجدنا لك شريك رحلة!', body: `التجمع عند ${p.checkpoint} يوم ${date('ar', p.date)}، موعد الركوب ${time('ar', p.time)}. مقعدك: ${seat('ar', p.seat)}. نصيبك: ${money('ar', p.share)}. نبحث الآن عن سائق.` }),
  },
  match_suggestion: {
    en: (p) => ({ title: 'A passenger matching your trip just booked', body: `Someone from ${p.area} is going to ${p.destination}, arriving at ${time('en', p.time)}. Ask to share the ride.` }),
    ar: (p) => ({ title: 'راكب يناسب رحلتك حجز الآن', body: `راكب من ${p.area} متجه إلى ${p.destination} للوصول الساعة ${time('ar', p.time)}. اطلب مشاركة الرحلة.` }),
  },
  ride_available: {
    en: (p) => ({ title: 'New shared ride available', body: `2 passengers · ${p.checkpoint} → ${p.destination} · pickup ${date('en', p.date)} ${time('en', p.time)} · ${money('en', p.fare)}` }),
    ar: (p) => ({ title: 'رحلة مشتركة جديدة متاحة', body: `راكبان · ${p.checkpoint} ← ${p.destination} · الركوب ${date('ar', p.date)} ${time('ar', p.time)} · ${money('ar', p.fare)}` }),
  },
  partner_proposed: {
    en: (p) => ({ title: 'Ride together every week?', body: `${p.name} would like to share this ride with you every ${days('en', p.weekdays)}. Open Requests to accept.` }),
    ar: (p) => ({ title: 'تركبان معًا كل أسبوع؟', body: `يريد ${p.name} مشاركة هذه الرحلة معك كل ${days('ar', p.weekdays)}. افتح الطلبات للموافقة.` }),
  },
  partner_accepted: {
    en: (p) => ({ title: 'Weekly partner confirmed', body: `${p.name} agreed. Your trips together are now booked automatically every week.` }),
    ar: (p) => ({ title: 'تم تأكيد شريك الأسبوع', body: `وافق ${p.name}. ستُحجز رحلاتكما معًا تلقائيًا كل أسبوع.` }),
  },
  partner_declined: {
    en: (p) => ({ title: 'Weekly invitation declined', body: `${p.name} prefers not to ride every week. You can still book together any time.` }),
    ar: (p) => ({ title: 'تم رفض الدعوة الأسبوعية', body: `يفضل ${p.name} عدم الركوب كل أسبوع. يمكنكما الحجز معًا في أي وقت.` }),
  },
  partner_ended: {
    en: (p) => ({ title: 'Weekly rides stopped', body: `${p.name} stopped riding together every week. Your repeating ride stays; we'll look for other passengers.` }),
    ar: (p) => ({ title: 'توقفت الرحلات الأسبوعية', body: `أوقف ${p.name} الركوب معًا كل أسبوع. تبقى رحلتك المتكررة وسنبحث عن ركاب آخرين.` }),
  },
  partner_matched: {
    en: (p) => ({ title: `Booked with ${p.name}`, body: `Your weekly ride on ${date('en', p.date)} is booked. Your pickup is at ${time('en', p.time)}.` }),
    ar: (p) => ({ title: `تم الحجز مع ${p.name}`, body: `تم حجز رحلتكما الأسبوعية يوم ${date('ar', p.date)}. موعد ركوبك الساعة ${time('ar', p.time)}.` }),
  },
  partner_match_failed: {
    en: (p) => ({ title: 'Weekly ride not booked', body: `We couldn't book your weekly ride together on ${date('en', p.date)}. Your request is open, so other passengers can join.` }),
    ar: (p) => ({ title: 'لم يتم حجز الرحلة الأسبوعية', body: `تعذر حجز رحلتكما الأسبوعية يوم ${date('ar', p.date)}. طلبك مفتوح ويمكن لركاب آخرين الانضمام.` }),
  },
    late_fee: {
    en: (p) => ({ title: 'Late fee', body: `The driver waited ${p.minutes} minute(s) past the 5 free minutes. ${money('en', p.fee)} is added to your fare for the driver.` }),
    ar: (p) => ({ title: 'رسوم تأخير', body: `انتظرك السائق ${p.minutes} دقيقة بعد الدقائق الخمس المجانية. أضيف ${money('ar', p.fee)} إلى أجرتك للسائق.` }),
  },
  driver_late_paid: {
    en: (p) => ({ title: 'Your driver was late', body: `The driver arrived ${p.minutes} minute(s) after the 10 free minutes. ${money('en', p.amount)} was added to your Splitt wallet.` }),
    ar: (p) => ({ title: 'تأخر سائقك', body: `وصل السائق متأخرًا ${p.minutes} دقيقة بعد الدقائق العشر المجانية. أضيف ${money('ar', p.amount)} إلى محفظتك في سبليت.` }),
  },
  strike: {
    en: (p) => ({
      title: p.consequence === 'suspended' ? 'Account suspended' : p.consequence === 'fine' ? 'Strike and fine' : 'Warning',
      body: `${{ driver_no_show: 'You did not come to a ride.', late_withdraw: 'You withdrew within 2 hours of pickup.', passenger_no_show: 'You missed a ride.' }[p.reason]} This is strike ${p.count} in ${p.days} days. ${
        p.consequence === 'suspended' ? 'Your account is suspended until Splitt reviews it.' : p.consequence === 'fine' ? (p.fine ? `A fine of ${money('en', p.fine)} was charged.` : 'This one is charged.') : 'This time it is only a warning.'} In an emergency, contact Splitt support.`,
    }),
    ar: (p) => ({
      title: p.consequence === 'suspended' ? 'تم إيقاف الحساب' : p.consequence === 'fine' ? 'مخالفة وغرامة' : 'تحذير',
      body: `${{ driver_no_show: 'لم تحضر إلى رحلة.', late_withdraw: 'انسحبت قبل موعد الركوب بأقل من ساعتين.', passenger_no_show: 'تغيبت عن رحلة.' }[p.reason]} هذه المخالفة رقم ${p.count} خلال ${p.days} يومًا. ${
        p.consequence === 'suspended' ? 'تم إيقاف حسابك حتى تراجعه سبليت.' : p.consequence === 'fine' ? (p.fine ? `تم خصم غرامة ${money('ar', p.fine)}.` : 'تم احتسابها عليك.') : 'هذه المرة مجرد تحذير.'} في حالات الطوارئ تواصل مع دعم سبليت.`,
    }),
  },
  account_reactivated: {
    en: () => ({ title: 'Account active again', body: 'Splitt reviewed your account. You can use Splitt again; please keep to the pickup times.' }),
    ar: () => ({ title: 'تم تفعيل حسابك مجددًا', body: 'راجعت سبليت حسابك ويمكنك استخدام التطبيق مرة أخرى. من فضلك التزم بمواعيد الركوب.' }),
  },
  strike_waived: {
    en: () => ({ title: 'Strike removed', body: 'Splitt reviewed your case and removed the strike. Any fine has been refunded to your wallet.' }),
    ar: () => ({ title: 'تم إلغاء المخالفة', body: 'راجعت سبليت حالتك وألغت المخالفة، وتمت إعادة أي غرامة إلى محفظتك.' }),
  },
    pickup_changed: {
    en: (p) => ({ title: 'Pickup updated', body: `${p.name} changed their pickup. Your pickup is now ${time('en', p.time)}; you pay ${money('en', p.share)}.` }),
    ar: (p) => ({ title: 'تم تحديث الركوب', body: `غيّر ${p.name} طريقة ركوبه. موعد ركوبك الآن ${time('ar', p.time)}، وتدفع ${money('ar', p.share)}.` }),
  },
  pickup_changed_driver: {
    en: (p) => ({ title: 'Pickup changed', body: `${p.name} is now picked up ${p.mode === 'home' ? 'at home' : 'at a meeting point'}. Your trip screen is updated; first pickup ${time('en', p.time)}.` }),
    ar: (p) => ({ title: 'تغيّر مكان الركوب', body: `${p.name} سيركب الآن ${p.mode === 'home' ? 'من المنزل' : 'من نقطة تجمع'}. تم تحديث شاشة الرحلة، وأول ركوب الساعة ${time('ar', p.time)}.` }),
  },
  ride_bonus: {
    en: (p) => ({ title: `Bonus ${money('en', p.bonus)}: ride starting soon`, body: `2 passengers · ${p.checkpoint} → ${p.destination} · pickup ${time('en', p.time)} · ${money('en', p.fare)} + ${money('en', p.bonus)} bonus from Splitt.` }),
    ar: (p) => ({ title: `مكافأة ${money('ar', p.bonus)}: رحلة تبدأ قريبًا`, body: `راكبان · ${p.checkpoint} ← ${p.destination} · الركوب ${time('ar', p.time)} · ${money('ar', p.fare)} + مكافأة ${money('ar', p.bonus)} من سبليت.` }),
  },
  ride_confirmed: {
    en: (p) => ({ title: 'Ride confirmed — driver assigned', body: `${p.driver} (${p.car}, ${p.plate}) will ${p.home ? 'pick you up at home' : `meet you at ${p.checkpoint}`} on ${date('en', p.date)}. Pickup ${time('en', p.time)}.` }),
    ar: (p) => ({ title: 'تم تأكيد الرحلة — تم تعيين سائق', body: `${p.driver} (${p.car}، ${p.plate}) ${p.home ? 'سيأخذك من منزلك' : `سيقابلك عند ${p.checkpoint}`} يوم ${date('ar', p.date)}. موعد الركوب ${time('ar', p.time)}.` }),
  },
  ride_assigned: {
    en: (p) => ({ title: 'Ride assigned to you', body: `Be at ${p.home ? "the first passenger's home" : p.checkpoint} by ${p.arriveBy} on ${date('en', p.date)}. 2 passengers.` }),
    ar: (p) => ({ title: 'تم إسناد رحلة إليك', body: `كن عند ${p.home ? 'منزل الراكب الأول' : p.checkpoint} قبل ${p.arriveBy} يوم ${date('ar', p.date)}. راكبان.` }),
  },
  driver_rejected: {
    en: (p) => p.withdrew
      ? { title: 'Your driver cancelled', body: 'Your driver can no longer make it. We are looking for another driver for you.' }
      : { title: 'A driver declined your ride', body: "Don't worry — your ride is still visible to other drivers. We'll notify you when one accepts." },
    ar: (p) => p.withdrew
      ? { title: 'اعتذر السائق', body: 'لم يعد السائق قادرًا على الحضور. نبحث لك عن سائق آخر.' }
      : { title: 'سائق اعتذر عن رحلتك', body: 'لا تقلق — رحلتك ما زالت ظاهرة لسائقين آخرين. سنبلغك عند قبول أحدهم.' },
  },
  ride_status_changed: {
    en: (p) => ({
      driver_arrived: { title: 'Your driver has arrived', body: p.home ? 'Your driver is waiting outside your home. Please head to the car.' : `Your driver is waiting at ${p.checkpoint}. Please head to the car.` },
      in_progress: { title: 'Trip started', body: 'Your shared ride is on its way. Have a safe trip!' },
      completed: { title: 'Trip completed', body: `You have arrived. Your share: ${money('en', p.share ?? 0)}. Rate your trip in the app.` },
      driver_completed: { title: 'Trip completed', body: `Fare ${money('en', p.fare)} · Splitt fee ${money('en', p.fee)} · Your earnings ${money('en', p.net)}.` },
    })[p.status],
    ar: (p) => ({
      driver_arrived: { title: 'وصل السائق', body: p.home ? 'السائق في انتظارك أمام منزلك. توجّه إلى السيارة من فضلك.' : `السائق في انتظارك عند ${p.checkpoint}. توجّه إلى السيارة من فضلك.` },
      in_progress: { title: 'بدأت الرحلة', body: 'رحلتك المشتركة في الطريق. رحلة سعيدة!' },
      completed: { title: 'انتهت الرحلة', body: `وصلت بالسلامة. نصيبك: ${money('ar', p.share ?? 0)}. قيّم رحلتك من التطبيق.` },
      driver_completed: { title: 'انتهت الرحلة', body: `الأجرة ${money('ar', p.fare)} · رسوم سبليت ${money('ar', p.fee)} · أرباحك ${money('ar', p.net)}.` },
    })[p.status],
  },
  passenger_no_show: {
    en: (p) => p.charged
      ? { title: 'No-show fee charged', body: `You did not come to your pickup again. As stated in the Terms, a no-show fee of ${money('en', p.share)} (your half of the fare) goes to the driver${
        p.wallet ? ' and was taken from your wallet.' : '. Settle it from the Wallet screen before your next booking.'}${(p.count ?? 0) < 3 ? ' A third missed ride within 90 days suspends your account.' : ''}` }
      : { title: 'Warning: you missed your ride', body: 'The driver reported you did not come to your pickup. This time it is only a warning. From your next no-show you pay your half of the fare, and a third within 90 days suspends your account.' },
    ar: (p) => p.charged
      ? { title: 'تم احتساب رسوم عدم الحضور', body: `لم تحضر إلى مكان ركوبك مرة أخرى. وفقًا للشروط تُحتسب رسوم عدم حضور قدرها ${money('ar', p.share)} (نصف الأجرة) لصالح السائق${
        p.wallet ? '، وتم خصمها من محفظتك.' : '. سددها من شاشة المحفظة قبل حجزك القادم.'}${(p.count ?? 0) < 3 ? ' الغياب الثالث خلال 90 يومًا يوقف حسابك.' : ''}` }
      : { title: 'تنبيه: لم تحضر رحلتك', body: 'أبلغ السائق أنك لم تحضر إلى مكان ركوبك. هذه المرة مجرد تنبيه. من الغياب القادم ستدفع نصف الأجرة، والغياب الثالث خلال 90 يومًا يوقف حسابك.' },
  },
  partner_no_show_choice: {
    en: (p) => ({ title: 'Your ride partner did not come', body: `Continue alone and pay the full fare of ${money('en', p.total)}, or cancel the trip at no cost. Please decide in the app within ${p.minutes} minutes.` }),
    ar: (p) => ({ title: 'شريكك في الرحلة لم يحضر', body: `أكمل الرحلة بمفردك وادفع الأجرة كاملة ${money('ar', p.total)}، أو ألغِ الرحلة دون أي تكلفة. من فضلك قرر من التطبيق خلال ${p.minutes} دقائق.` }),
  },
  solo_accepted: {
    en: (p) => ({ title: 'Passenger will travel alone', body: `The passenger agreed to pay the full fare of ${money('en', p.total)}. You can start the trip.` }),
    ar: (p) => ({ title: 'الراكب سيسافر بمفرده', body: `وافق الراكب على دفع الأجرة كاملة ${money('ar', p.total)}. يمكنك بدء الرحلة.` }),
  },
  ride_cancelled_no_show: {
    en: (p) => ({ title: 'Trip cancelled', body: p.forDriver
      ? 'The trip was cancelled because a passenger did not come and the other passenger chose not to pay the full fare.'
      : 'The trip was cancelled because your partner did not come. You have not been charged.' }),
    ar: (p) => ({ title: 'تم إلغاء الرحلة', body: p.forDriver
      ? 'تم إلغاء الرحلة لأن أحد الراكبين لم يحضر واختار الراكب الآخر عدم دفع الأجرة كاملة.'
      : 'تم إلغاء الرحلة لأن شريكك لم يحضر. لم يتم خصم أي مبلغ منك.' }),
  },
  ride_cancelled: {
    en: (p) => ({ title: p.forDriver ? 'Ride cancelled' : 'Your shared ride was cancelled', body: p.forDriver
      ? `A passenger cancelled the ${date('en', p.date)} ${time('en', p.time)} ride.`
      : 'Your ride partner cancelled and it is too late to find a new partner for this trip.' }),
    ar: (p) => ({ title: p.forDriver ? 'تم إلغاء الرحلة' : 'تم إلغاء رحلتك المشتركة', body: p.forDriver
      ? `ألغى أحد الركاب رحلة ${date('ar', p.date)} ${time('ar', p.time)}.`
      : 'ألغى شريكك الرحلة ولم يعد هناك وقت لإيجاد شريك جديد لهذه الرحلة.' }),
  },
  driver_no_show: {
    en: (p) => p.forDriver
      ? { title: 'Ride cancelled — you did not arrive', body: `You did not mark arrival for the ${date('en', p.date)} ${time('en', p.time)} ride, so it was cancelled. This lowers your reliability score.` }
      : { title: 'Your driver did not arrive', body: `Sorry — your driver did not come for the ${date('en', p.date)} ${time('en', p.time)} ride. The ride is cancelled and you have not been charged.` },
    ar: (p) => p.forDriver
      ? { title: 'أُلغيت الرحلة — لم تصل', body: `لم تسجل وصولك لرحلة ${date('ar', p.date)} ${time('ar', p.time)}، لذلك تم إلغاؤها. يؤثر ذلك على معدل التزامك.` }
      : { title: 'لم يصل السائق', body: `نأسف — لم يحضر السائق لرحلة ${date('ar', p.date)} ${time('ar', p.time)}. تم إلغاء الرحلة ولم يتم خصم أي مبلغ منك.` },
  },
  request_reopened: {
    en: () => ({ title: 'Your ride partner cancelled', body: 'Your request is open again so another passenger can join you.' }),
    ar: () => ({ title: 'ألغى شريكك الرحلة', body: 'طلبك مفتوح من جديد ليتمكن راكب آخر من الانضمام إليك.' }),
  },
  request_expired: {
    en: (p) => ({ title: 'No ride partner found', body: `We couldn't find a passenger to share your ${date('en', p.date)} ${time('en', p.time)} ride, so the request has expired.` }),
    ar: (p) => ({ title: 'لم نجد شريك رحلة', body: `لم نتمكن من إيجاد راكب يشاركك رحلة ${date('ar', p.date)} ${time('ar', p.time)}، لذلك انتهى الطلب.` }),
  },
  ride_expired: {
    en: (p) => ({ title: 'No driver available', body: `Sorry — no driver accepted your ${date('en', p.date)} ${time('en', p.time)} shared ride. You have not been charged.` }),
    ar: (p) => ({ title: 'لا يوجد سائق متاح', body: `نأسف — لم يقبل أي سائق رحلتك المشتركة ${date('ar', p.date)} ${time('ar', p.time)}. لم يتم خصم أي مبلغ.` }),
  },
  verification_updated: {
    en: (p) => p.status === 'approved'
      ? { title: 'Account approved', body: p.role === 'driver' ? 'Your driver account is approved. You can now see and accept shared rides.' : 'Your account is verified. You can now book shared rides.' }
      : { title: 'Verification needs attention', body: `Your verification was not approved: ${p.note}. Please re-upload your documents.` },
    ar: (p) => p.status === 'approved'
      ? { title: 'تم توثيق الحساب', body: p.role === 'driver' ? 'تم اعتماد حسابك كسائق. يمكنك الآن رؤية الرحلات المشتركة وقبولها.' : 'تم توثيق حسابك. يمكنك الآن حجز رحلات مشتركة.' }
      : { title: 'التوثيق يحتاج إلى مراجعة', body: `لم يتم قبول التوثيق: ${p.note}. من فضلك أعد رفع مستنداتك.` },
  },
  recurring_posted: {
    en: (p) => ({ title: 'Your repeating ride is posted', body: `${p.destination} · ${date('en', p.date)} at ${time('en', p.time)}. We'll tell you when someone wants to share it.` }),
    ar: (p) => ({ title: 'تم نشر رحلتك المتكررة', body: `${p.destination} · ${date('ar', p.date)} الساعة ${time('ar', p.time)}. سنبلغك عندما يريد أحد مشاركتها.` }),
  },
  recurring_skipped: {
    en: (p) => ({ title: 'Repeating ride skipped', body: `We couldn't post your ride for ${date('en', p.date)} because ${SKIP_REASONS[p.reason]?.en ?? 'of a booking rule'}.` }),
    ar: (p) => ({ title: 'تم تخطي الرحلة المتكررة', body: `لم نتمكن من نشر رحلتك ليوم ${date('ar', p.date)} لأن ${SKIP_REASONS[p.reason]?.ar ?? 'أحد قواعد الحجز يمنع ذلك'}.` }),
  },
  wallet_topup: {
    en: (p) => ({ title: 'Wallet topped up', body: `${money('en', p.amount)} was added to your Splitt wallet.` }),
    ar: (p) => ({ title: 'تم شحن المحفظة', body: `تمت إضافة ${money('ar', p.amount)} إلى محفظة سبليت.` }),
  },
  wallet_payout: {
    en: (p) => ({ title: 'Payout sent', body: `${money('en', p.amount)} from your wallet was paid out to you.` }),
    ar: (p) => ({ title: 'تم تحويل أرباحك', body: `تم صرف ${money('ar', p.amount)} من محفظتك.` }),
  },
  support_new: {
    en: (p) => ({ title: 'New message for support', body: `${p.name} wrote about: ${SUPPORT_TOPICS.en[p.category] ?? p.category}.` }),
    ar: (p) => ({ title: 'رسالة جديدة للدعم', body: `كتب ${p.name} بخصوص: ${SUPPORT_TOPICS.ar[p.category] ?? p.category}.` }),
  },
  support_reply: {
    en: () => ({ title: 'Splitt support replied', body: 'Open Help & support to read the answer.' }),
    ar: () => ({ title: 'رد فريق دعم Splitt', body: 'افتح المساعدة والدعم لقراءة الرد.' }),
  },
  driver_change_new: {
    en: (p) => ({ title: p.kind === 'license' ? 'Renewed licence to check' : 'New car to check', body: `${p.name} sent new ${p.kind === 'license' ? 'licence' : 'car'} details and a photo.` }),
    ar: (p) => ({ title: p.kind === 'license' ? 'رخصة مجددة للمراجعة' : 'سيارة جديدة للمراجعة', body: `أرسل ${p.name} بيانات ${p.kind === 'license' ? 'الرخصة' : 'السيارة'} الجديدة مع صورة.` }),
  },
  driver_change_approved: {
    en: (p) => ({ title: p.kind === 'license' ? 'Licence updated' : 'Car updated', body: p.kind === 'license' ? 'Your renewed driving licence is approved.' : 'Your new car is approved. Passengers now see its details.' }),
    ar: (p) => ({ title: p.kind === 'license' ? 'تم تحديث الرخصة' : 'تم تحديث السيارة', body: p.kind === 'license' ? 'تمت الموافقة على رخصة القيادة المجددة.' : 'تمت الموافقة على سيارتك الجديدة. يرى الركاب بياناتها الآن.' }),
  },
  driver_change_rejected: {
    en: (p) => ({ title: p.kind === 'license' ? 'Licence update not approved' : 'Car update not approved', body: `${p.note} You can send it again from Profile.` }),
    ar: (p) => ({ title: p.kind === 'license' ? 'لم تتم الموافقة على تحديث الرخصة' : 'لم تتم الموافقة على تحديث السيارة', body: `${p.note} يمكنك إرساله مرة أخرى من الملف الشخصي.` }),
  },
  license_expiring: {
    en: (p) => ({ title: 'Your driving licence expires soon', body: `It expires on ${date('en', p.date)}. Renew it and update it in Profile so you can keep accepting rides.` }),
    ar: (p) => ({ title: 'رخصة القيادة ستنتهي قريبًا', body: `تنتهي يوم ${date('ar', p.date)}. جددها وحدّثها من الملف الشخصي لتستمر في قبول الرحلات.` }),
  },
  license_expired: {
    en: () => ({ title: 'Your driving licence has expired', body: 'You cannot accept rides until you update your renewed licence in Profile.' }),
    ar: () => ({ title: 'انتهت رخصة القيادة', body: 'لا يمكنك قبول رحلات حتى تحدّث رخصتك المجددة من الملف الشخصي.' }),
  },
  password_changed: {
    en: () => ({ title: 'Your password was changed', body: 'Other phones were signed out. If this was not you, reset your password and contact Splitt support.' }),
    ar: () => ({ title: 'تم تغيير كلمة المرور', body: 'تم تسجيل الخروج من الأجهزة الأخرى. إذا لم تكن أنت، أعد تعيين كلمة المرور وتواصل مع دعم Splitt.' }),
  },
  phone_changed: {
    en: (p) => ({ title: 'Your phone number was changed', body: `You now sign in with the number ending in ${p.last}. If this was not you, contact Splitt support.` }),
    ar: (p) => ({ title: 'تم تغيير رقم الهاتف', body: `ستسجل الدخول الآن بالرقم المنتهي بـ ${p.last}. إذا لم تكن أنت، تواصل مع دعم Splitt.` }),
  },
  sos_alert: {
    en: (p) => ({ title: '🚨 SOS on ride #' + p.rideId, body: `${p.name} pressed SOS. ${p.note ?? ''}`.trim() }),
    ar: (p) => ({ title: '🚨 استغاثة في الرحلة رقم ' + p.rideId, body: `${p.name} ضغط زر الاستغاثة. ${p.note ?? ''}`.trim() }),
  },
};

export function render(type, lang, params) {
  const t = TEMPLATES[type];
  if (!t) throw new Error(`Unknown notification type ${type}`);
  const out = (t[lang] ?? t.en)(params ?? {});
  if (!out) throw new Error(`Template ${type} produced nothing for ${JSON.stringify(params)}`);
  return lang === 'ar' && t.ar ? { ...out, title: arabicText(out.title), body: arabicText(out.body) } : out;
}

/** Arabic counted words: 1 → "دقيقة واحدة", 2 → "دقيقتان", 3–10 → "دقائق" (11 and up keep the singular). */
const AR_COUNTED = {
  'دقيقة': ['دقيقة واحدة', 'دقيقتان', 'دقائق'],
  'ساعة': ['ساعة واحدة', 'ساعتان', 'ساعات'],
  'رحلة': ['رحلة واحدة', 'رحلتان', 'رحلات'],
  'يوم': ['يوم واحد', 'يومان', 'أيام'],
};

/** Arabic texts: Arabic digits (ride numbers, minutes) and correctly counted words. */
export function arabicText(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)))
    .replace(/(^|[^٠-٩٫])([٠-٩]+) (دقيقة|ساعة|رحلة|يوم)(?![ء-ي])/g, (all, pre, digits, word) => {
      const n = Number(digits.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
      const [one, two, few] = AR_COUNTED[word];
      if (n === 1) return pre + one;
      if (n === 2) return pre + two;
      if (n >= 3 && n <= 10) return `${pre}${digits} ${few}`;
      return all;
    });
}
