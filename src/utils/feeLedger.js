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

export const formatClassLabel = (classObj) => {
  if (!classObj || typeof classObj !== 'object' || !classObj.name) return '';
  return classObj.section ? `${classObj.name} - ${classObj.section}` : classObj.name;
};

/**
 * Filter payments belonging only to the student's current class/stage
 * (excludes payments collected in previous classes prior to promotion).
 */
export const filterPaymentsForCurrentClass = ({ student, payments = [], targetSessionId = null }) => {
  const currentClassId = student?.classRoom?._id
    ? student.classRoom._id.toString()
    : student?.classRoom?.toString() || '';

  return payments.filter((p) => {
    const paymentClassId = p.classRoom?._id
      ? p.classRoom._id.toString()
      : p.classRoom?.toString() || '';

    if (paymentClassId && currentClassId) {
      if (paymentClassId !== currentClassId) return false;
      if (
        student?.isPromoted &&
        student?.promotedAt &&
        new Date(p.paymentDate) < new Date(student.promotedAt) &&
        !p.isPromotedAtPayment
      ) {
        return false;
      }
      return true;
    }

    if (
      targetSessionId &&
      p.academicSession &&
      (p.academicSession._id || p.academicSession).toString() !== targetSessionId.toString()
    ) {
      return false;
    }

    if (student?.isPromoted && student?.promotedAt && new Date(p.paymentDate) < new Date(student.promotedAt)) {
      return false;
    }

    return true;
  });
};

/**
 * Resolve the class name a payment belongs to (snapshot first, then chronological
 * promotionHistory / promotedFromClass fallback for legacy payments).
 */
export const resolvePaymentClassMeta = (payment, student) => {
  const currentClassName = formatClassLabel(student?.classRoom) || '';
  let paymentClassName = (payment?.className || '').trim();

  if (!paymentClassName && payment?.classRoom && typeof payment.classRoom === 'object' && payment.classRoom.name) {
    paymentClassName = formatClassLabel(payment.classRoom);
  }

  const pTime = payment?.paymentDate ? new Date(payment.paymentDate).getTime() : 0;

  if (!paymentClassName && Array.isArray(student?.promotionHistory) && student.promotionHistory.length > 0 && pTime) {
    const sortedHistory = [...student.promotionHistory].sort(
      (a, b) => new Date(a.promotedAt).getTime() - new Date(b.promotedAt).getTime()
    );
    const matchedStep = sortedHistory.find((step) => pTime < new Date(step.promotedAt).getTime());
    if (matchedStep?.fromClassName) {
      paymentClassName = matchedStep.fromClassName;
    }
  }

  if (
    !paymentClassName &&
    student?.isPromoted &&
    student?.promotedAt &&
    pTime &&
    pTime < new Date(student.promotedAt).getTime() &&
    student?.promotedFromClass
  ) {
    paymentClassName = student.promotedFromClass;
  }

  if (!paymentClassName) {
    paymentClassName = currentClassName || student?.promotedFromClass || 'N/A';
  }

  const wasPromotedAfterPayment = Boolean(
    currentClassName &&
      paymentClassName &&
      paymentClassName !== 'N/A' &&
      currentClassName !== paymentClassName
  );

  return {
    paymentClassName,
    currentClassName,
    wasPromotedAfterPayment,
  };
};

/**
 * Return immutable string fields for a receipt (stored snapshot strings first,
 * with read-only fallback for legacy receipts created before snapshotting).
 */
export const buildReceiptSnapshotStrings = (payment, student = null, school = null) => {
  const { paymentClassName } = resolvePaymentClassMeta(payment, student);
  const pTime = payment?.paymentDate ? new Date(payment.paymentDate).getTime() : 0;

  let resolvedRollNo = (payment?.rollNo || '').trim();
  if (!resolvedRollNo && Array.isArray(student?.promotionHistory) && student.promotionHistory.length > 0 && pTime) {
    const sorted = [...student.promotionHistory].sort(
      (a, b) => new Date(a.promotedAt).getTime() - new Date(b.promotedAt).getTime()
    );
    const step = sorted.find((h) => pTime < new Date(h.promotedAt).getTime());
    if (step?.fromRollNo) resolvedRollNo = step.fromRollNo;
  }
  if (!resolvedRollNo) resolvedRollNo = student?.rollNo || '';

  const fallbackStudentName = student
    ? `${student.firstName || ''} ${student.lastName || ''}`.trim()
    : '';

  return {
    studentName: (payment?.studentName || '').trim() || fallbackStudentName || 'N/A',
    admissionNo: (payment?.admissionNo || '').trim() || student?.admissionNo || 'N/A',
    rollNo: resolvedRollNo || 'N/A',
    parentName: (payment?.parentName || '').trim() || student?.parentName || '',
    className: (payment?.className || '').trim() || paymentClassName || 'N/A',
    sessionName:
      (payment?.sessionName || '').trim() ||
      payment?.academicSession?.name ||
      student?.academicSession?.name ||
      '',
    schoolSnapshot: {
      name: (payment?.schoolName || '').trim() || school?.name || 'School ERP',
      code: (payment?.schoolCode || '').trim() || school?.code || 'DPS',
      city: (payment?.schoolCity || '').trim() || school?.city || '',
      address: (payment?.schoolAddress || '').trim() || school?.address || '',
      phone: (payment?.schoolPhone || '').trim() || school?.phone || '',
      email: (payment?.schoolEmail || '').trim() || school?.email || '',
      logo: payment?.schoolLogo || school?.logo || '',
    },
  };
};

/**
 * Compute fee summary for a previous class before/at promotion time so we clearly
 * show whether previous class dues were cleared ("No Due") or had remaining dues.
 */
export const buildPreviousClassFeeSummary = ({
  student,
  fromClassId = null,
  fromClassName = '',
  beforeDate = null,
  payments = [],
  feeStructure = null,
  school = null,
}) => {
  const targetClassId = fromClassId ? fromClassId.toString() : '';
  const cutoffTime = beforeDate ? new Date(beforeDate).getTime() : null;

  const prevPayments = payments.filter((p) => {
    const pClassId = p.classRoom?._id ? p.classRoom._id.toString() : p.classRoom?.toString() || '';
    if (targetClassId && pClassId) {
      return pClassId === targetClassId;
    }
    if (cutoffTime && p.paymentDate) {
      return new Date(p.paymentDate).getTime() < cutoffTime;
    }
    return false;
  });

  const totalPaid = prevPayments.reduce((sum, p) => sum + (Number(p.amountPaid) || 0), 0);

  if (!feeStructure) {
    return {
      className: fromClassName,
      totalAnnualFee: totalPaid,
      dueTillDate: totalPaid,
      totalPaid,
      pendingDue: 0,
      sessionBalanceDue: 0,
      isCleared: true,
      statusLabel: totalPaid > 0 ? 'Paid • No Due' : 'No Due',
    };
  }

  const ledger = computeStudentFeeLedger({
    student: {
      ...(typeof student?.toObject === 'function' ? student.toObject() : student),
      isPromoted: false,
    },
    feeStructure,
    payments: prevPayments,
    school,
  });

  const isCleared = ledger.pendingDue === 0;
  let statusLabel = 'Pending Due';
  if (ledger.sessionBalanceDue === 0) {
    statusLabel = 'All Fees Cleared (No Due)';
  } else if (ledger.pendingDue === 0) {
    statusLabel = 'No Due Till Date';
  }

  return {
    className: fromClassName,
    totalAnnualFee: ledger.totalAnnualFee,
    dueTillDate: ledger.dueTillDate,
    totalPaid: ledger.totalPaid,
    pendingDue: ledger.pendingDue,
    sessionBalanceDue: ledger.sessionBalanceDue,
    isCleared,
    statusLabel,
  };
};
