require('dotenv').config();

const dns = require('dns');
if (process.env.MONGO_URI && process.env.MONGO_URI.startsWith('mongodb+srv://')) {
  try {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
    console.log('Set Node.js DNS servers to Google DNS:', dns.getServers());
  } catch (e) {
    console.error('Failed to set DNS servers:', e);
  }
}

const express = require('express');
const mongoose = require('mongoose');
mongoose.set('bufferCommands', false); // Fail fast when DB is offline

const cors = require('cors');

const productRoutes = require('./routes/productRoutes');

const authRoutes = require('./routes/authRoutes');

const orderRoutes = require('./routes/orderRoutes');

const uploadRoutes = require('./routes/uploadRoutes');

const dashboardRoutes = require('./routes/dashboardRoutes');

const userRoutes = require('./routes/userRoutes');

const expenseRoutes = require('./routes/expenseRoutes');

const supplierRoutes = require('./routes/supplierRoutes');

const couponRoutes = require('./routes/couponRoutes');

const settingsRoutes = require('./routes/settingsRoutes');
const reviewRoutes = require('./routes/reviewRoutes');
const referralRoutes = require('./routes/referralRoutes');
const moderatorRoutes = require('./routes/moderatorRoutes');
const analyticsRoutes = require('./routes/analyticsRoutes');
const mediaRoutes = require('./routes/mediaRoutes');
const contactRoutes = require('./routes/contactRoutes');
const affiliateRoutes = require('./routes/affiliateRoutes');
const stockAdjustmentRoutes = require('./routes/stockAdjustmentRoutes');
const loanRoutes = require('./routes/loanRoutes');
const landingPageRoutes = require('./routes/landingPageRoutes');

const app = express();

// MIDDLEWARE
app.use(cors());

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// ROUTES
app.get('/', (req, res) => {
  res.send('Backend Running...');
});

// Graceful fallback for API routes when MongoDB is offline
app.use('/api', (req, res, next) => {
  if (req.path === '/products/robots/txt') {
    return next();
  }
  if (mongoose.connection.readyState !== 1) {
    console.warn('[AI Studio] Database offline — returning mock empty response');
    if (req.method === 'GET') {
      return res.json(req.path.endsWith('s') || req.path.endsWith('s/') ? [] : {});
    }
    return res.status(503).json({ error: 'Service temporarily unavailable (database offline)' });
  }
  next();
});

app.use('/api/auth', authRoutes);

app.use('/api/products', productRoutes);

app.use('/api/orders', orderRoutes);

app.use('/api/upload', uploadRoutes);

app.use('/api/dashboard', dashboardRoutes);
app.use('/api/users', userRoutes);

// Dynamic Team API for About Page
app.get('/api/team', async (req, res) => {
  try {
    const User = require('./models/User');
    const team = await User.find({
      role: { $in: ['admin', 'moderator'] }
    }).select('-password -otp -otpExpires -isVerified');

    // Filter to only those who have populated at least a name and position
    const activeTeam = team.filter(member => member.position && member.name);

    // Sort by role (admin first), then by position priority (Founder, Admin, etc.)
    activeTeam.sort((a, b) => {
      const roleA = a.role === 'admin' ? 1 : 2;
      const roleB = b.role === 'admin' ? 1 : 2;
      if (roleA !== roleB) return roleA - roleB;

      const posA = (a.position || '').toLowerCase().trim();
      const posB = (b.position || '').toLowerCase().trim();

      const getPosScore = (pos) => {
        if (pos.includes('founder')) return 1;
        if (pos === 'admin') return 2;
        if (pos.includes('senior admin')) return 3;
        if (pos.includes('senior moderator')) return 4;
        if (pos.includes('moderator')) return 5;
        return 99;
      };

      return getPosScore(posA) - getPosScore(posB);
    });

    res.json(activeTeam);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.use('/api/expenses', expenseRoutes);

app.use('/api/suppliers', supplierRoutes);

app.use('/api/coupons', couponRoutes);

app.use('/api/settings', settingsRoutes);

app.use('/api/reviews', reviewRoutes);

app.use('/api/referrals', referralRoutes);

app.use('/api/moderator', moderatorRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/media', mediaRoutes);
app.use('/api/contacts', contactRoutes);
app.use('/api/affiliates', affiliateRoutes);
app.use('/api/adjustments', stockAdjustmentRoutes);
app.use('/api/loans', loanRoutes);
app.use('/api/landing-pages', landingPageRoutes);

// Express error middleware fallback for offline database errors
app.use((err, req, res, next) => {
  if (
    err.name === 'MongooseError' ||
    err.name === 'MongoNetworkError' ||
    (err.message && err.message.includes('buffering timed out'))
  ) {
    console.warn('[AI Studio] Database offline — returning mock empty response');
    if (req.method === 'GET') {
      return res.json(req.path.endsWith('s') || req.path.endsWith('s/') ? [] : {});
    }
    return res.status(503).json({ error: 'Service temporarily unavailable (database offline)' });
  }
  next(err);
});

// Background Job: Check for due bills that reached their due date and email admin
const checkDueBillsAndAlert = async () => {
  try {
    const Order = require('./models/Order');
    const { sendDueBillAlert } = require('./utils/sendEmail');

    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const dueOrders = await Order.find({
      dueStatus: 'Due',
      dueDate: { $ne: null, $lte: todayEnd },
      $or: [
        { dueWarningSentAt: null },
        { dueWarningSentAt: { $lt: todayStart } }
      ]
    });

    if (dueOrders.length > 0) {
      console.log(`[Due Bill Job] Found ${dueOrders.length} due orders for warning alerts.`);
      for (const order of dueOrders) {
        await sendDueBillAlert(order);
        order.dueWarningSentAt = new Date();
        await order.save();
      }
    }
  } catch (error) {
    console.error('[Due Bill Job Error] Failed to run due checks:', error);
  }
};

// MONGODB
const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
const connectDB = () => {
  mongoose
    .connect(mongoUri || 'mongodb://127.0.0.1:27017/mock', {
      serverSelectionTimeoutMS: mongoUri ? 5000 : 2000,
    })
    .then(async () => {
      console.log('MongoDB Connected successfully');
      try {
        // Safely drop the old legacy non-sparse email unique index if it exists in MongoDB
        const indexes = await mongoose.connection.db.collection('users').indexes();
        const emailIndex = indexes.find(idx => idx.name === 'email_1');
        if (emailIndex && !emailIndex.sparse) {
          await mongoose.connection.db.collection('users').dropIndex('email_1');
          console.log('Successfully dropped old non-sparse email unique index (email_1)');
        }
      } catch (err) {
        console.log('Note: email_1 index was not dropped (probably already removed or did not exist)');
      }

      try {
        const Order = require('./models/Order');
        const updateRes = await Order.collection.updateMany(
          { moderatorUser: { $ne: null } },
          [
            { $set: { receivedBy: "$moderatorUser" } }
          ]
        );
        if (updateRes.modifiedCount > 0) {
          console.log(`[Migration] Migrated ${updateRes.modifiedCount} old moderator orders' handlers successfully.`);
        }
      } catch (migrationErr) {
        console.error('[Migration Error] Failed to migrate handlers:', migrationErr);
      }
      
      // Run due check immediately on startup
      checkDueBillsAndAlert();
      // Run due check every 1 hour
      setInterval(checkDueBillsAndAlert, 60 * 60 * 1000);
    })
    .catch(err => {
      const msg = err && err.message ? err.message : '';
      const isAuthError = /bad auth|authentication failed|auth failed/i.test(msg);
      console.log('MongoDB unavailable — running in offline fallback mode');
      if (mongoUri && !isAuthError) {
        setTimeout(connectDB, 30000);
      }
    });
};

connectDB();

// SERVER
const PORT = process.env.PORT || 3000;

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
});
