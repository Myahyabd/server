const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Otp = require('../models/Otp');
const protect = require('../middleware/authMiddleware');
const { sendOtpEmail } = require('../utils/sendEmail');
const ActionLog = require('../models/ActionLog');

const router = express.Router();

const validatePassword = (password) => {
  return password && password.length >= 6;
};

const normalizeEmail = (email) => {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
};

const isValidEmail = (email) => {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
};

// 1. SEND OTP FOR REGISTRATION (EMAIL)
router.post('/send-otp', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);

    if (!email || !isValidEmail(email)) {
      return res.status(400).json({ message: 'Valid email address is required' });
    }

    // Check if user already exists and is verified
    const existingUser = await User.findOne({ email });
    if (existingUser && existingUser.isVerified) {
      return res.status(400).json({ message: 'Email address already registered' });
    }

    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes validity

    await Otp.deleteMany({ email, purpose: 'register' });
    await Otp.create({
      email,
      otp,
      purpose: 'register',
      verified: false,
      expiresAt,
    });

    await sendOtpEmail(email, otp, 'register');

    res.status(200).json({ message: 'OTP sent successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 2. VERIFY OTP FOR REGISTRATION (EMAIL)
router.post('/verify-otp', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const otp = req.body.otp ? String(req.body.otp).trim() : '';

    if (!email || !otp) {
      return res.status(400).json({ message: 'Email and OTP are required' });
    }

    const otpRecord = await Otp.findOne({ email, purpose: 'register' }).sort({ createdAt: -1 });
    if (!otpRecord || otpRecord.otp !== otp || new Date() > otpRecord.expiresAt) {
      return res.status(400).json({ message: 'Invalid or expired OTP' });
    }

    otpRecord.verified = true;
    otpRecord.expiresAt = new Date(Date.now() + 30 * 60 * 1000); // Allow 30 mins to complete registration
    await otpRecord.save();

    res.status(200).json({ message: 'OTP verified successfully. You can now complete registration.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 3. COMPLETE REGISTRATION (VERIFIED EMAIL + PASSWORD + NAME + PHONE)
router.post('/register', async (req, res) => {
  try {
    const { name, password, role, address } = req.body;
    const email = normalizeEmail(req.body.email);
    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';

    if (!name || !email || !phone || !password) {
      return res.status(400).json({ message: 'Name, email, phone, and password are required' });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({ message: 'Valid email address is required' });
    }

    if (!validatePassword(password)) {
      return res.status(400).json({
        message: 'Password must be at least 6 characters.',
      });
    }

    const verifiedOtp = await Otp.findOne({
      email,
      purpose: 'register',
      verified: true,
    }).sort({ createdAt: -1 });

    if (!verifiedOtp || new Date() > verifiedOtp.expiresAt) {
      return res.status(400).json({ message: 'Please verify your email address first' });
    }

    const existingEmailUser = await User.findOne({ email });
    if (existingEmailUser && existingEmailUser.isVerified) {
      return res.status(400).json({ message: 'Email address already registered' });
    }

    const existingPhoneUser = await User.findOne({ phone });
    if (
      existingPhoneUser &&
      (!existingEmailUser || existingPhoneUser._id.toString() !== existingEmailUser._id.toString())
    ) {
      return res.status(400).json({ message: 'Phone number already registered' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    let user = existingEmailUser;
    if (!user) {
      user = new User({
        name: name.trim(),
        email,
        phone,
        password: hashedPassword,
        isVerified: true,
      });
    } else {
      user.name = name.trim();
      user.email = email;
      user.phone = phone;
      user.password = hashedPassword;
      user.isVerified = true;
      user.otp = null;
      user.otpExpires = null;
    }

    if (role === 'moderator') {
      user.role = 'customer';
      user.isModeratorPending = true;
      user.address = address || '';
    }

    await user.save();
    await Otp.deleteMany({ email, purpose: 'register' });

    try {
      await ActionLog.create({
        type: 'register',
        user: user._id,
        sessionToken: req.body.sessionToken || 'direct_register_session'
      });
    } catch (err) {
      console.error('Failed to log registration action:', err);
    }

    // Create Token for auto-login
    const token = jwt.sign(
      { id: user._id },
      process.env.JWT_SECRET,
      { expiresIn: '365d' }
    );

    res.status(201).json({
      message: 'Registration completed successfully',
      token,
      user: {
        id: user._id,
        name: user.name,
        phone: user.phone,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 4. EMAIL LOGIN (WITH PHONE FALLBACK FOR EXISTING ACCOUNTS)
router.post('/login', async (req, res) => {
  try {
    const { email, phone, password } = req.body;
    const rawIdentifier = typeof email === 'string' && email.trim()
      ? email.trim()
      : (typeof phone === 'string' ? phone.trim() : '');

    if (!rawIdentifier || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    // Primary lookup by normalized email; fall back to phone for legacy accounts
    let user = await User.findOne({ email: rawIdentifier.toLowerCase() });
    if (!user) {
      user = await User.findOne({ phone: rawIdentifier });
    }

    if (!user) {
      return res.status(400).json({ message: 'User not registered' });
    }

    if (user.role === 'customer' && !user.isVerified) {
      return res.status(400).json({ message: 'Email not verified' });
    }

    // Check Password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Wrong password' });
    }

    // Create Token
    const token = jwt.sign(
      { id: user._id },
      process.env.JWT_SECRET,
      { expiresIn: '365d' }
    );

    try {
      await ActionLog.create({
        type: 'login',
        user: user._id,
        sessionToken: req.body.sessionToken || 'direct_login_session'
      });
    } catch (err) {
      console.error('Failed to log login action:', err);
    }

    // Response
    res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 5. SEND OTP FOR PASSWORD RESET (EMAIL)
router.post('/forgot-password', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);

    if (!email || !isValidEmail(email)) {
      return res.status(400).json({ message: 'Valid email address is required' });
    }

    const user = await User.findOne({ email });
    if (!user || (user.role === 'customer' && !user.isVerified)) {
      return res.status(400).json({ message: 'Email address not registered' });
    }

    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    await Otp.deleteMany({ email, purpose: 'reset-password' });
    await Otp.create({
      email,
      otp,
      purpose: 'reset-password',
      verified: false,
      expiresAt,
    });

    await sendOtpEmail(email, otp, 'reset-password');

    res.status(200).json({ message: 'Password reset OTP sent successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 6. RESET PASSWORD WITH EMAIL OTP
router.post('/reset-password', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const otp = req.body.otp ? String(req.body.otp).trim() : '';
    const { newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      return res.status(400).json({ message: 'All fields are required' });
    }

    if (!validatePassword(newPassword)) {
      return res.status(400).json({
        message: 'Password must be at least 6 characters.',
      });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ message: 'User not found' });
    }

    const otpRecord = await Otp.findOne({ email, purpose: 'reset-password' }).sort({ createdAt: -1 });
    if (!otpRecord || otpRecord.otp !== otp || new Date() > otpRecord.expiresAt) {
      return res.status(400).json({ message: 'Invalid or expired OTP' });
    }

    // Hash and Save New Password
    user.password = await bcrypt.hash(newPassword, 10);
    user.otp = null;
    user.otpExpires = null;
    await user.save();

    await Otp.deleteMany({ email, purpose: 'reset-password' });

    res.status(200).json({ message: 'Password reset successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 8. TEMPORARY: SET PHONE FOR LEGACY EMAIL USER
router.post('/set-admin-phone', async (req, res) => {
  try {
    const { email, phone, secret } = req.body;
    
    // Safety check using JWT_SECRET to prevent unauthorized calls
    if (secret !== process.env.JWT_SECRET) {
      return res.status(401).json({ message: 'Unauthorized secret' });
    }

    if (!email || !phone) {
      return res.status(400).json({ message: 'Email and phone are required' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(404).json({ message: 'User with this email not found' });
    }

    user.phone = phone;
    user.isVerified = true; // Verify so they can login immediately
    await user.save();

    res.json({ message: `Successfully updated phone number of ${user.name} to ${phone}` });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// CHANGE PASSWORD (Logged In User)
router.put('/change-password', protect, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: 'Current password and new password are required' });
    }

    if (!validatePassword(newPassword)) {
      return res.status(400).json({
        message: 'Password must be at least 6 characters.',
      });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Incorrect current password' });
    }

    user.password = await bcrypt.hash(newPassword, 10);
    await user.save();

    res.json({ message: 'Password updated successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
