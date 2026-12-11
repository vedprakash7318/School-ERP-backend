/**
 * Computes a student's real-life fee ledger from their admission/promotion month
 * through the active academic session, separating:
 * - Months before admission/promotion (excluded / not charged)
 * - Promoted students: skips Admission Fee heads unless school/student policy charges it
 * - Due till current month (elapsed months + one-time/annual fees)
 * - Upcoming future months in the session
 * - FIFO payment allocation across one-time fees and monthly fees
 */
export const isAdmissionFeeHead = (head) => {
  if (!head) return false;
  if (head.isAdmissionFee === true) return true;
  return /admission/i.test(head.name || '');
};

export const computeStudentFeeLedger = ({ student, feeStructure, payments = [], school = null }) => {
  const totalPaid = payments.reduce((sum, p) => sum + (Number(p.amountPaid) || 0), 0);
  const fullAnnualStructureFee = feeStructure ? Number(feeStructure.totalAnnualFee) || 0 : 0;

  const isPromoted = Boolean(student?.isPromoted);
  const effectiveChargeAdmissionOnPromotion =
    student?.chargeAdmissionFeeOnPromotion !== null &&
    student?.chargeAdmissionFeeOnPromotion !== undefined
      ? Boolean(student.chargeAdmissionFeeOnPromotion)
      : Boolean(school?.chargeAdmissionFeeOnPromotion);
  const shouldSkipAdmissionFee = isPromoted && !effectiveChargeAdmissionOnPromotion;

  const heads = feeStructure?.heads || [];
  const skippedAdmissionAmount = shouldSkipAdmissionFee
    ? heads
        .filter((h) => isAdmissionFeeHead(h))
        .reduce((sum, h) => sum + (Number(h.amount) || 0) * (parseInt(h.frequency, 10) || 1), 0)
    : 0;

  const activeHeads = shouldSkipAdmissionFee ? heads.filter((h) => !isAdmissionFeeHead(h)) : heads;
  const monthlyHeads = activeHeads.filter((h) => Number(h.frequency) === 12);
  const monthlyFeeAmount = monthlyHeads.reduce((sum, h) => sum + (Number(h.amount) || 0), 0);
  const nonMonthlyAnnualFee = activeHeads
    .filter((h) => Number(h.frequency) !== 12)
    .reduce((sum, h) => sum + (Number(h.amount) || 0) * (parseInt(h.frequency, 10) || 1), 0);

  const oneTimeFeeAmount =
    heads.length > 0
      ? Math.max(0, nonMonthlyAnnualFee)
      : Math.max(0, fullAnnualStructureFee - monthlyFeeAmount * 12 - skippedAdmissionAmount);

  const sessionStart = student?.academicSession?.startDate
    ? new Date(student.academicSession.startDate)
    : new Date(new Date().getFullYear(), 3, 1); // April default
  const startYear = sessionStart.getFullYear();
  const startMonthIdx = sessionStart.getMonth();

  // Promoted students are charged for the full academic session starting from Session Start (e.g. April),
  // regardless of which month the promotion was performed (even December).
  const rawAdmDate = student?.admissionDate || student?.createdAt || new Date();
  const admDate = new Date(rawAdmDate);
  const admMonthStart = isPromoted
    ? new Date(startYear, startMonthIdx, 1)
    : new Date(admDate.getFullYear(), admDate.getMonth(), 1);

  const now = new Date();
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  let remainingPaid = totalPaid;
  const oneTimePaid = Math.min(remainingPaid, oneTimeFeeAmount);
  remainingPaid -= oneTimePaid;
  const oneTimeDue = Math.max(0, oneTimeFeeAmount - oneTimePaid);

  const monthlySchedule = [];
  let applicableMonthsCount = 0;
  let elapsedApplicableMonthsCount = 0;

  for (let i = 0; i < 12; i++) {
    const monthDate = new Date(startYear, startMonthIdx + i, 1);

    // Skip months before the student's admission month
    if (monthDate < admMonthStart) {
      continue;
    }

    applicableMonthsCount += 1;
    const isUpcoming = monthDate > currentMonthStart;
    if (!isUpcoming) {
      elapsedApplicableMonthsCount += 1;
    }

    const label = monthDate.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
    const feeAmt = monthlyFeeAmount;
    const paidAmt = Math.min(remainingPaid, feeAmt);
    remainingPaid -= paidAmt;
    const dueAmt = Math.max(0, feeAmt - paidAmt);

    let status = 'DUE';
    if (feeAmt === 0) {
      status = 'NO_FEE';
    } else if (dueAmt === 0) {
      status = 'PAID';
    } else if (paidAmt > 0) {
      status = 'PARTIAL';
    } else if (isUpcoming) {
      status = 'UPCOMING';
    }

    monthlySchedule.push({
      month: label,
      feeAmount: feeAmt,
      paidAmount: paidAmt,
      dueAmount: dueAmt,
      isUpcoming,
      status,
    });
  }

  const applicableSessionTotal = oneTimeFeeAmount + monthlyFeeAmount * applicableMonthsCount;
  const dueTillDate = oneTimeFeeAmount + monthlyFeeAmount * elapsedApplicableMonthsCount;
  const pendingDue = Math.max(0, dueTillDate - totalPaid);
  const sessionBalanceDue = Math.max(0, applicableSessionTotal - totalPaid);

  return {
    totalAnnualFee: applicableSessionTotal,
    fullAnnualStructureFee,
    applicableSessionTotal,
    dueTillDate,
    totalPaid,
    pendingDue,
    balanceDue: pendingDue,
    sessionBalanceDue,
    isFullyPaid: pendingDue === 0,
    isSessionFullyPaid: sessionBalanceDue === 0,
    applicableMonthsCount,
    elapsedApplicableMonthsCount,
    isPromoted,
    promotedFromClass: student?.promotedFromClass || '',
    admissionFeeSkipped: shouldSkipAdmissionFee,
    skippedAdmissionAmount,
    chargeAdmissionFeeOnPromotion: effectiveChargeAdmissionOnPromotion,
    admissionMonthLabel: admMonthStart.toLocaleDateString('en-IN', {
      month: 'short',
      year: 'numeric',
    }),
    oneTimeFee: {
      feeAmount: oneTimeFeeAmount,
      paidAmount: oneTimePaid,
      dueAmount: oneTimeDue,
      status:
        oneTimeFeeAmount === 0
          ? 'NO_FEE'
          : oneTimeDue === 0
          ? 'PAID'
          : oneTimePaid > 0
          ? 'PARTIAL'
          : 'DUE',
    },
    monthlySchedule,
  };
};
