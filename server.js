const express = require('express');
const cors = require('cors');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const EXERCISES_FILE = path.join(DATA_DIR, 'exercises.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads', 'videos');

for (const directory of [DATA_DIR, UPLOADS_DIR]) {
  fs.mkdirSync(directory, { recursive: true });
}

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use('/uploads/videos', express.static(UPLOADS_DIR));
app.use(express.static(path.join(ROOT_DIR, 'public')));

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, UPLOADS_DIR),
  filename: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    callback(null, `exercise-${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    const allowed = ['video/mp4', 'video/webm'];
    const extension = ['.mp4', '.webm'].includes(path.extname(file.originalname).toLowerCase());
    if (!allowed.includes(file.mimetype) || !extension) {
      callback(new Error('Only .mp4 and .webm videos are allowed'), false);
      return;
    }
    callback(null, true);
  }
});

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return fallback;
    }
    throw error;
  }
}

function writeJson(filePath, value) {
  // Atomic rename prevents a server restart from leaving a half-written JSON file.
  const temporaryFile = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(temporaryFile, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryFile, filePath);
}

function readExercises() {
  const stored = readJson(EXERCISES_FILE, { exercises: [] });
  return Array.isArray(stored) ? stored : stored.exercises || [];
}

function writeExercises(exercises) {
  writeJson(EXERCISES_FILE, { exercises });
}

function readUsers() {
  const stored = readJson(USERS_FILE, { users: [] });
  return Array.isArray(stored) ? stored : stored.users || [];
}

function writeUsers(users) {
  writeJson(USERS_FILE, { users });
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function parseDuration(value) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null;
}

function removeUploadedVideo(videoUrl) {
  if (!videoUrl || !videoUrl.startsWith('/uploads/videos/')) return;
  const filename = path.basename(videoUrl);
  const filePath = path.join(UPLOADS_DIR, filename);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
}

function validateExerciseFields(body) {
  const name = normalizeText(body.name);
  const description = normalizeText(body.description);
  const goal = normalizeText(body.goal || body.category);
  const location = normalizeText(body.location);
  const difficulty = normalizeText(body.difficulty);
  const phase = normalizeText(body.phase);
  const duration = parseDuration(body.duration);

  if (!name || !description || !goal || !location || !difficulty || !phase || !duration) {
    return { error: 'Name, description, goal, location, difficulty, phase, and duration are required.' };
  }
  if (!['home', 'outdoor', 'any'].includes(location)) {
    return { error: 'Location must be home, outdoor, or any.' };
  }
  if (!['beginner', 'intermediate', 'advanced'].includes(difficulty)) {
    return { error: 'Difficulty must be beginner, intermediate, or advanced.' };
  }
  if (!['warmup', 'main', 'cooldown'].includes(phase)) {
    return { error: 'Phase must be warmup, main, or cooldown.' };
  }
  return { exercise: { name, description, goal, location, difficulty, phase, duration } };
}

function exerciseFromRequest(body, file, existing) {
  const validated = validateExerciseFields(body);
  if (validated.error) return validated;

  const externalUrl = normalizeText(body.videoUrl);
  const videoUrl = file ? `/uploads/videos/${file.filename}` : externalUrl || existing?.videoUrl || '';
  return {
    exercise: {
      ...validated.exercise,
      videoUrl,
      id: existing?.id
    }
  };
}

function normalizeUserId(value) {
  const userId = normalizeText(value).toLowerCase();
  return userId || 'guest';
}

function ensureUser(users, userId) {
  const normalizedId = normalizeUserId(userId);
  let user = users.find((item) => item.id === normalizedId);
  if (!user) {
    user = {
      id: normalizedId,
      preferences: {},
      completedWorkouts: [],
      createdAt: new Date().toISOString()
    };
    users.push(user);
  }
  if (!Array.isArray(user.completedWorkouts)) user.completedWorkouts = [];
  if (!user.preferences || typeof user.preferences !== 'object') user.preferences = {};
  if (!Number.isFinite(user.points)) user.points = user.completedWorkouts.length * 20;
  if (!Array.isArray(user.completedDates)) {
    user.completedDates = [...new Set(user.completedWorkouts
      .map((workout) => workout.completedAt)
      .filter(Boolean)
      .map((date) => date.slice(0, 10)))];
  }
  return user;
}

function getDateKey(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

function getConsecutiveStreak(dateKeys) {
  const dates = [...new Set(dateKeys)].sort();
  if (!dates.length) return { current: 0, longest: 0 };

  let longest = 1;
  let run = 1;
  for (let index = 1; index < dates.length; index += 1) {
    const previous = new Date(`${dates[index - 1]}T00:00:00Z`);
    const current = new Date(`${dates[index]}T00:00:00Z`);
    const difference = Math.round((current - previous) / 86400000);
    run = difference === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }

  const today = new Date().toISOString().slice(0, 10);
  const yesterdayDate = new Date();
  yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
  const yesterday = yesterdayDate.toISOString().slice(0, 10);
  let current = 0;
  let cursor = dates.includes(today) ? today : dates.includes(yesterday) ? yesterday : '';

  while (cursor && dates.includes(cursor)) {
    current += 1;
    const cursorDate = new Date(`${cursor}T00:00:00Z`);
    cursorDate.setUTCDate(cursorDate.getUTCDate() - 1);
    cursor = cursorDate.toISOString().slice(0, 10);
  }

  return { current, longest };
}

function getStreakSummary(user) {
  const completedDates = [...new Set([
    ...(user.completedDates || []),
    ...user.completedWorkouts.map((workout) => getDateKey(workout.completedAt))
  ].filter(Boolean))].sort();
  const streak = getConsecutiveStreak(completedDates);
  const today = new Date();
  const dayIndex = (today.getUTCDay() + 6) % 7;
  const monday = new Date(today);
  monday.setUTCDate(today.getUTCDate() - dayIndex);
  monday.setUTCHours(0, 0, 0, 0);

  const week = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday);
    date.setUTCDate(monday.getUTCDate() + index);
    const dateKey = date.toISOString().slice(0, 10);
    return {
      day: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][index],
      date: dateKey,
      completed: completedDates.includes(dateKey),
      isToday: dateKey === new Date().toISOString().slice(0, 10)
    };
  });

  const workoutCount = user.completedWorkouts.length;
  const achievementDefinitions = [
    { id: 'first-workout', title: 'First Step', description: 'Complete your first workout.', icon: '✓', unlocked: workoutCount >= 1 },
    { id: 'three-day-streak', title: 'On a Roll', description: 'Reach a 3-day streak.', icon: '🔥', unlocked: streak.longest >= 3 },
    { id: 'seven-day-streak', title: 'Week Warrior', description: 'Reach a 7-day streak.', icon: '🏆', unlocked: streak.longest >= 7 },
    { id: 'ten-workouts', title: 'Ten Strong', description: 'Complete 10 workouts.', icon: '10', unlocked: workoutCount >= 10 },
    { id: 'perfect-week', title: 'Perfect Week', description: 'Check in every day this week.', icon: '★', unlocked: week.every((day) => day.completed) }
  ];

  return {
    currentStreak: streak.current,
    longestStreak: streak.longest,
    points: user.points,
    completedWorkoutCount: workoutCount,
    week,
    achievements: achievementDefinitions,
    recentHistory: [...user.completedWorkouts].reverse().slice(0, 5).map((workout) => ({
      completedAt: workout.completedAt,
      goal: workout.goal || 'Workout',
      durationMinutes: workout.durationMinutes || 0
    }))
  };
}

function matchesGoal(exercise, goal) {
  return exercise.goal === goal || exercise.goal === 'all';
}

function matchesLocation(exercise, location) {
  return exercise.location === location || exercise.location === 'any';
}

function getExercisePool(exercises, goal, location, phase, difficulty) {
  const byGoal = exercises.filter((exercise) => matchesGoal(exercise, goal));
  const goalPool = byGoal.length ? byGoal : exercises;
  const byLocation = goalPool.filter((exercise) => matchesLocation(exercise, location));
  const locationPool = byLocation.length ? byLocation : goalPool;
  const phasePool = locationPool.filter((exercise) => exercise.phase === phase);
  if (!phasePool.length) return [];

  const difficultyRank = { beginner: 0, intermediate: 1, advanced: 2 };
  const requestedRank = difficultyRank[difficulty] ?? 0;
  return phasePool.sort((a, b) => {
    const aDistance = Math.abs(difficultyRank[a.difficulty] - requestedRank);
    const bDistance = Math.abs(difficultyRank[b.difficulty] - requestedRank);
    return aDistance - bDistance || a.duration - b.duration;
  });
}

function pickExercise(pool, usedIds, history, sequenceIndex) {
  const available = pool.filter((exercise) => !usedIds.has(exercise.id));
  const candidates = available.length ? available : pool;
  if (!candidates.length) return null;

  const lastSequence = history.lastSequence || [];
  const useCounts = history.useCounts || {};
  const ranked = [...candidates].sort((a, b) => {
    const aWasLast = lastSequence[sequenceIndex] === a.id ? 1 : 0;
    const bWasLast = lastSequence[sequenceIndex] === b.id ? 1 : 0;
    if (aWasLast !== bWasLast) return bWasLast - aWasLast;
    return (useCounts[a.id] || 0) - (useCounts[b.id] || 0);
  });

  return ranked[0];
}

function buildPhase(pool, targetSeconds, usedIds, history, sequenceIndex, intensity) {
  const selected = [];
  let remaining = targetSeconds;
  let attempts = 0;

  while (remaining >= 10 && attempts < 20) {
    const exercise = pickExercise(pool, usedIds, history, sequenceIndex + selected.length);
    if (!exercise) break;
    const scaledDuration = Math.max(10, Math.round(exercise.duration * intensity));
    const duration = Math.min(remaining, scaledDuration);
    selected.push({ ...exercise, duration });
    usedIds.add(exercise.id);
    remaining -= duration;
    attempts += 1;
  }

  return selected;
}

function buildWorkout(exercises, request, user) {
  const targetMinutes = [10, 15, 20].includes(Number(request.time)) ? Number(request.time) : 10;
  const targetSeconds = targetMinutes * 60;
  const difficulty = ['beginner', 'intermediate', 'advanced'].includes(request.fitnessLevel)
    ? request.fitnessLevel
    : 'beginner';
  const location = ['home', 'outdoor'].includes(request.location) ? request.location : 'home';
  const goal = normalizeText(request.goal) || 'lose_fat';
  const completedCount = user.completedWorkouts.length;
  const intensity = Math.min(1.25, 0.9 + ({ beginner: 0, intermediate: 0.1, advanced: 0.2 }[difficulty]) + completedCount * 0.03);
  const history = {
    lastSequence: user.completedWorkouts.at(-1)?.exerciseIds || [],
    useCounts: user.completedWorkouts.reduce((counts, workout) => {
      (workout.exerciseIds || []).forEach((id) => { counts[id] = (counts[id] || 0) + 1; });
      return counts;
    }, {})
  };

  // Assemble each phase to a target duration rather than repeating the same loop.
  const phaseTargets = {
    warmup: Math.round(targetSeconds * 0.15),
    main: Math.round(targetSeconds * 0.7),
    cooldown: Math.round(targetSeconds * 0.15)
  };
  const usedIds = new Set();
  const plan = [];

  for (const phase of ['warmup', 'main', 'cooldown']) {
    const pool = getExercisePool(exercises, goal, location, phase, difficulty);
    const phaseExercises = buildPhase(pool, phaseTargets[phase], usedIds, history, plan.length, intensity);
    plan.push(...phaseExercises.map((exercise) => ({ ...exercise, phase })));
  }

  if (plan.length === 0) {
    return { planMeta: `${targetMinutes} minutes • No matching exercises`, exercises: [] };
  }

  // History changes ranking and intensity; the sequence swap prevents an exact repeat.
  const sequence = plan.map((exercise) => exercise.id);
  const lastSequence = history.lastSequence;
  if (lastSequence.length === sequence.length && sequence.every((id, index) => id === lastSequence[index]) && plan.length > 1) {
    [plan[0], plan[1]] = [plan[1], plan[0]];
  }

  const goalLabel = goal === 'custom' ? normalizeText(request.customGoal) || 'Custom goal' : goal.replaceAll('_', ' ');
  return {
    planMeta: `${targetMinutes} minutes • ${goalLabel} • ${difficulty}`,
    exercises: plan
  };
}

app.post('/api/login', (req, res) => {
  const userId = normalizeUserId(req.body.username || req.body.userId);
  const users = readUsers();
  ensureUser(users, userId);
  writeUsers(users);
  res.json({ success: true, userId, username: userId });
});

app.post('/api/workout/generate', (req, res) => {
  try {
    const users = readUsers();
    const userId = normalizeUserId(req.body.userId);
    const user = ensureUser(users, userId);
    user.preferences = {
      goal: normalizeText(req.body.goal) || 'lose_fat',
      customGoal: normalizeText(req.body.customGoal),
      time: [10, 15, 20].includes(Number(req.body.time)) ? Number(req.body.time) : 10,
      location: ['home', 'outdoor'].includes(req.body.location) ? req.body.location : 'home',
      fitnessLevel: ['beginner', 'intermediate', 'advanced'].includes(req.body.fitnessLevel)
        ? req.body.fitnessLevel
        : 'beginner',
      updatedAt: new Date().toISOString()
    };
    writeUsers(users);

    const result = buildWorkout(readExercises(), req.body, user);
    res.json({ success: true, userId, ...result });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Unable to generate workout.' });
  }
});

app.post('/api/workout/complete', (req, res) => {
  try {
    const users = readUsers();
    const user = ensureUser(users, req.body.userId);
    const exerciseIds = Array.isArray(req.body.exerciseIds)
      ? req.body.exerciseIds.map(String).filter(Boolean)
      : [];
    const completedAt = new Date().toISOString();
    user.completedWorkouts.push({
      completedAt,
      goal: normalizeText(req.body.goal),
      durationMinutes: Number(req.body.durationMinutes) || 0,
      exerciseIds
    });
    const dateKey = completedAt.slice(0, 10);
    user.completedDates = [...new Set([...(user.completedDates || []), dateKey])];
    user.points = (Number(user.points) || 0) + 20;
    writeUsers(users);
    res.json({
      success: true,
      completedWorkouts: user.completedWorkouts.length,
      points: user.points,
      streak: getStreakSummary(user)
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Unable to save workout history.' });
  }
});

app.get('/api/users/:userId/streak', (req, res) => {
  try {
    const users = readUsers();
    const user = ensureUser(users, req.params.userId);
    writeUsers(users);
    res.json({ success: true, userId: user.id, ...getStreakSummary(user) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Unable to load streak details.' });
  }
});

app.get('/api/exercises', (req, res) => {
  const { goal, location, difficulty, phase } = req.query;
  let exercises = readExercises();
  if (goal) exercises = exercises.filter((exercise) => exercise.goal === goal);
  if (location) exercises = exercises.filter((exercise) => exercise.location === location || exercise.location === 'any');
  if (difficulty) exercises = exercises.filter((exercise) => exercise.difficulty === difficulty);
  if (phase) exercises = exercises.filter((exercise) => exercise.phase === phase);
  res.json({ success: true, exercises });
});

app.post('/api/exercises', upload.single('video'), (req, res) => {
  try {
    const result = exerciseFromRequest(req.body, req.file);
    if (result.error) {
      if (req.file) removeUploadedVideo(`/uploads/videos/${req.file.filename}`);
      return res.status(400).json({ success: false, message: result.error });
    }

    const exercises = readExercises();
    const exercise = {
      ...result.exercise,
      id: `exercise-${Date.now()}-${Math.round(Math.random() * 1e9)}`
    };
    exercises.push(exercise);
    writeExercises(exercises);
    res.status(201).json({ success: true, exercise });
  } catch (error) {
    if (req.file) removeUploadedVideo(`/uploads/videos/${req.file.filename}`);
    console.error(error);
    res.status(500).json({ success: false, message: 'Unable to create exercise.' });
  }
});

app.put('/api/exercises/:id', upload.single('video'), (req, res) => {
  try {
    const exercises = readExercises();
    const index = exercises.findIndex((exercise) => exercise.id === req.params.id);
    if (index === -1) {
      if (req.file) removeUploadedVideo(`/uploads/videos/${req.file.filename}`);
      return res.status(404).json({ success: false, message: 'Exercise not found.' });
    }

    const result = exerciseFromRequest(req.body, req.file, exercises[index]);
    if (result.error) {
      if (req.file) removeUploadedVideo(`/uploads/videos/${req.file.filename}`);
      return res.status(400).json({ success: false, message: result.error });
    }

    const oldVideoUrl = exercises[index].videoUrl;
    const updatedExercise = { ...result.exercise, id: req.params.id };
    exercises[index] = updatedExercise;
    writeExercises(exercises);
    if (req.file && oldVideoUrl !== updatedExercise.videoUrl) removeUploadedVideo(oldVideoUrl);
    res.json({ success: true, exercise: updatedExercise });
  } catch (error) {
    if (req.file) removeUploadedVideo(`/uploads/videos/${req.file.filename}`);
    console.error(error);
    res.status(500).json({ success: false, message: 'Unable to update exercise.' });
  }
});

app.delete('/api/exercises/:id', (req, res) => {
  try {
    const exercises = readExercises();
    const index = exercises.findIndex((exercise) => exercise.id === req.params.id);
    if (index === -1) return res.status(404).json({ success: false, message: 'Exercise not found.' });
    const [removed] = exercises.splice(index, 1);
    writeExercises(exercises);
    removeUploadedVideo(removed.videoUrl);
    res.json({ success: true, exercise: removed });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Unable to delete exercise.' });
  }
});

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) {
    return res.status(400).json({ success: false, message: error.message });
  }
  if (error) {
    return res.status(400).json({ success: false, message: error.message || 'Invalid request.' });
  }
  return res.status(500).json({ success: false, message: 'Unexpected server error.' });
});

app.listen(PORT, () => {
  console.log(`FitMicro server running at http://localhost:${PORT}`);
});
