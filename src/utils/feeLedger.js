/**
 * Computes a student's real-life fee ledger from their admission month
 * through the active academic session, separating:
 * - Months before admission (excluded / not charged)
 * - Due till current month (elapsed months + one-time/annual fees)
 * - Upcoming future months in the session
 * - FIFO payment allocation across one-time fees and monthly fees
 */
export const computeStudentFeeLedger = ({ student, feeStructure, payments = [] }) => {
  const totalPaid = payments.reduce((sum, p) => sum + (Number(p.amountPaid) || 0), 0);
  const fullAnnualStructureFee = feeStructure ? Number(feeStructure.totalAnnualFee) || 0 : 0;

  const monthlyHeads = (feeStructure?.heads || []).filter((h) => Number(h.frequency) === 12);
  const monthlyFeeAmount = monthlyHeads.reduce((sum, h) => sum + (Number(h.amount) || 0), 0);
  const oneTimeFeeAmount = Math.max(0, fullAnnualStructureFee - monthlyFeeAmount * 12);

  const sessionStart = student.academicSession?.startDate
    ? new Date(student.academicSession.startDate)
    : new Date(new Date().getFullYear(), 3, 1); // April default
  const startYear = sessionStart.getFullYear();
  const startMonthIdx = sessionStart.getMonth();

  // Admission month (use admissionDate if present, otherwise createdAt)
  const rawAdmDate = student.admissionDate || student.createdAt || new Date();
  const admDate = new Date(rawAdmDate);
  const admMonthStart = new Date(admDate.getFullYear(), admDate.getMonth(), 1);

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
