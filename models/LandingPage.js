const mongoose = require('mongoose');

const landingPageSchema = mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      default: null,
    },
    status: {
      type: String,
      enum: ['published', 'draft'],
      default: 'published',
    },
    isDigital: {
      type: Boolean,
      default: false,
    },
    allowCOD: {
      type: Boolean,
      default: false,
    },
    themeColor: {
      type: String,
      default: '#143D60',
    },

    // 1. Top Notice & Countdown Bar
    topNotice: {
      enabled: { type: Boolean, default: true },
      badge: { type: String, default: '🔥 বিশেষ রিলিজ অফার!' },
      text: { type: String, default: 'আজকের অর্ডারে পাচ্ছেন বিশেষ ছাড় • লাইফটাইম অ্যাক্সেস!' },
      deadlineHours: { type: Number, default: 6 },
    },

    // 2. Hero Section
    hero: {
      badge: { type: String, default: '⚡ প্রিমিয়াম এক্সক্লুসিভ অফার' },
      headline: { type: String, default: 'আপনার কাঙ্ক্ষিত ফলাফল অর্জনে সেরা গাইড' },
      subheadline: { type: String, default: 'প্রতিদিনের জীবনে প্রয়োগযোগ্য বিজ্ঞানভিত্তিক ও ব্যবহারিক সমাধান।' },
      tagline: { type: String, default: '' },
      author: { type: String, default: '' },
      format: { type: String, default: 'ডিজিটাল ই-বুক / প্রোডাক্ট' },
      regularPrice: { type: Number, default: 300 },
      discountPrice: { type: Number, default: 120 },
      discountPercent: { type: Number, default: 60 },
      heroImage: { type: String, default: '' },
      videoUrl: { type: String, default: '' },
      ctaButtonText: { type: String, default: '⚡ এখনই অর্ডার করুন' },
      secondaryCtaText: { type: String, default: '📑 বিস্তারিত দেখুন' },
      trustBadges: [
        {
          text: { type: String, default: '' },
          icon: { type: String, default: '⚡' },
        },
      ],
    },

    // 3. Pain Points / Problems
    painPoints: {
      enabled: { type: Boolean, default: true },
      badge: { type: String, default: '⚠️ আপনি কি এই সমস্যাগুলোর মুখোমুখি হচ্ছেন?' },
      headline: { type: String, default: 'কেন প্রতিদিন চেষ্টা করেও কাঙ্ক্ষিত ফল পাচ্ছেন না?' },
      subheadline: { type: String, default: 'এই বাধাগুলো আপনার সময় ও অগ্রগতি নষ্ট করছে?' },
      items: [
        {
          title: { type: String, default: '' },
          description: { type: String, default: '' },
          icon: { type: String, default: '📵' },
        },
      ],
    },

    // 4. Transformation & Benefits
    transformation: {
      enabled: { type: Boolean, default: true },
      badge: { type: String, default: '💡 এই প্রোডাক্ট থেকে আপনি যা পাবেন' },
      headline: { type: String, default: 'কীভাবে এটি আপনার জীবনে ইতিবাচক পরিবর্তন আনবে?' },
      subheadline: { type: String, default: 'বাস্তবসম্মত কৌশল ও প্রয়োগযোগ্য সুবিধা।' },
      benefits: [
        {
          title: { type: String, default: '' },
          desc: { type: String, default: '' },
          icon: { type: String, default: '🎯' },
        },
      ],
    },

    // 5. Chapters / Specs Section
    chaptersSection: {
      enabled: { type: Boolean, default: false },
      badge: { type: String, default: '📚 সূচিপত্র ও বিশদ বিবরণ' },
      headline: { type: String, default: 'এতে যা যা বিষয় সাজানো হয়েছে' },
      subheadline: { type: String, default: 'প্রতিটি অংশ অত্যন্ত সহজ ও কার্যকরভাবে উপস্থাপন করা হয়েছে।' },
      chapters: [
        {
          number: { type: String, default: '০১' },
          title: { type: String, default: '' },
          description: { type: String, default: '' },
          subChapters: [{ type: String }],
        },
      ],
    },

    // 6. Target Audience
    targetAudience: {
      enabled: { type: Boolean, default: true },
      badge: { type: String, default: '👥 এটি কাদের জন্য তৈরি?' },
      headline: { type: String, default: 'কাদের জন্য এটি অত্যন্ত কার্যকর?' },
      audiences: [
        {
          title: { type: String, default: '' },
          desc: { type: String, default: '' },
        },
      ],
    },

    // 7. Delivery Features / What you get
    features: {
      enabled: { type: Boolean, default: true },
      badge: { type: String, default: '✨ বিশেষ সুবিধা ও ডেলিভারি' },
      headline: { type: String, default: 'যেভাবে প্রোডাক্টটি সহজেই ব্যবহার করতে পারবেন' },
      items: [
        {
          title: { type: String, default: '' },
          desc: { type: String, default: '' },
          icon: { type: String, default: '⚡' },
        },
      ],
    },

    // 8. Author / Brand Promise Section
    authorSection: {
      enabled: { type: Boolean, default: true },
      badge: { type: String, default: '✍️ আমাদের প্রতিশ্রুতি ও নিশ্চয়তা' },
      headline: { type: String, default: '১০০% সন্তুষ্টির নিশ্চয়তা' },
      message: { type: String, default: 'আমাদের প্রতিটি প্রোডাক্ট সর্বোচ্চ মান নিশ্চিত করে তৈরি।' },
      guarantee: { type: String, default: '১০০% সন্তুষ্টির নিশ্চয়তা ও নিরাপদ ডেলিভারি।' },
    },

    // 9. FAQs
    faqs: [
      {
        q: { type: String, default: '' },
        a: { type: String, default: '' },
      },
    ],

    // 10. Support & Contacts
    support: {
      phone: { type: String, default: '01737224140' },
      whatsapp: { type: String, default: '01737224140' },
      email: { type: String, default: 'support@nushaat.com' },
      bkashNumber: { type: String, default: '01737224140' },
      nagadNumber: { type: String, default: '01737224140' },
      rocketNumber: { type: String, default: '01737224140' },
      guaranteeText: { type: String, default: '১০০% সন্তুষ্টির নিশ্চয়তা ও সার্বক্ষণিক গ্রাহক সহায়তা।' },
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model('LandingPage', landingPageSchema);
