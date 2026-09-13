const express = require('express');
const router = express.Router();
const LandingPage = require('../models/LandingPage');
const Product = require('../models/Product');
const protect = require('../middleware/authMiddleware');
const { adminOrModerator, adminOnly } = require('../middleware/roleMiddleware');

// ==============================
// 1. PUBLIC: GET LANDING PAGE BY SLUG
// ==============================
router.get('/public/:slug', async (req, res) => {
  try {
    const slug = req.params.slug.trim().toLowerCase();
    const landingPage = await LandingPage.findOne({ slug, status: 'published' }).populate('product');

    if (!landingPage) {
      return res.status(404).json({ message: 'Landing page not found or unpublished' });
    }

    res.json(landingPage);
  } catch (error) {
    console.error('Error fetching public landing page:', error);
    res.status(500).json({ message: error.message || 'Server error fetching landing page' });
  }
});

// ==============================
// 2. ADMIN: GET ALL LANDING PAGES
// ==============================
router.get('/', protect, adminOrModerator, async (req, res) => {
  try {
    const landingPages = await LandingPage.find({})
      .populate('product', 'name price salePrice images isDigital')
      .sort({ createdAt: -1 });

    res.json(landingPages);
  } catch (error) {
    console.error('Error listing landing pages:', error);
    res.status(500).json({ message: error.message });
  }
});

// ==============================
// 3. ADMIN: GET SINGLE LANDING PAGE BY ID
// ==============================
router.get('/:id', protect, adminOrModerator, async (req, res) => {
  try {
    const landingPage = await LandingPage.findById(req.params.id).populate('product');

    if (!landingPage) {
      return res.status(404).json({ message: 'Landing page not found' });
    }

    res.json(landingPage);
  } catch (error) {
    console.error('Error fetching landing page by ID:', error);
    res.status(500).json({ message: error.message });
  }
});

// ==============================
// 4. ADMIN: CREATE LANDING PAGE
// ==============================
router.post('/', protect, adminOrModerator, async (req, res) => {
  try {
    let slug = req.body.slug ? req.body.slug.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-_]/g, '') : '';
    if (!slug) {
      slug = 'lp-' + Date.now();
    }

    // Check slug uniqueness
    const existing = await LandingPage.findOne({ slug });
    if (existing) {
      slug = `${slug}-${Date.now().toString().slice(-4)}`;
    }

    const newLandingPage = await LandingPage.create({
      ...req.body,
      slug,
      product: req.body.product || null,
      createdBy: req.user.id,
    });

    res.status(201).json(newLandingPage);
  } catch (error) {
    console.error('Error creating landing page:', error);
    res.status(500).json({ message: error.message || 'Failed to create landing page' });
  }
});

// ==============================
// 5. ADMIN: UPDATE LANDING PAGE
// ==============================
router.put('/:id', protect, adminOrModerator, async (req, res) => {
  try {
    const landingPage = await LandingPage.findById(req.params.id);

    if (!landingPage) {
      return res.status(404).json({ message: 'Landing page not found' });
    }

    if (req.body.slug) {
      const formattedSlug = req.body.slug.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-_]/g, '');
      if (formattedSlug !== landingPage.slug) {
        const slugExists = await LandingPage.findOne({ slug: formattedSlug, _id: { $ne: req.params.id } });
        if (slugExists) {
          return res.status(400).json({ message: 'এই স্লাগ বা লিংকটি ইতিমধ্যে ব্যবহৃত হয়েছে। অন্য একটি স্লাগ দিন।' });
        }
        landingPage.slug = formattedSlug;
      }
    }

    // Update fields
    const fieldsToUpdate = [
      'title', 'product', 'status', 'isDigital', 'allowCOD', 'themeColor',
      'topNotice', 'hero', 'painPoints', 'transformation', 'chaptersSection',
      'targetAudience', 'features', 'authorSection', 'faqs', 'support'
    ];

    fieldsToUpdate.forEach(field => {
      if (req.body[field] !== undefined) {
        landingPage[field] = req.body[field];
      }
    });

    if (!landingPage.product) {
      landingPage.product = null;
    }

    const updated = await landingPage.save();
    res.json(updated);
  } catch (error) {
    console.error('Error updating landing page:', error);
    res.status(500).json({ message: error.message || 'Failed to update landing page' });
  }
});

// ==============================
// 6. ADMIN: DELETE LANDING PAGE
// ==============================
router.delete('/:id', protect, adminOnly, async (req, res) => {
  try {
    const landingPage = await LandingPage.findById(req.params.id);

    if (!landingPage) {
      return res.status(404).json({ message: 'Landing page not found' });
    }

    await landingPage.deleteOne();
    res.json({ message: 'Landing page deleted successfully' });
  } catch (error) {
    console.error('Error deleting landing page:', error);
    res.status(500).json({ message: error.message });
  }
});

// ==============================
// 7. SEED INITIAL EBOOK LANDING PAGE
// ==============================
router.post('/seed/initial-ebook', protect, adminOrModerator, async (req, res) => {
  try {
    const defaultSlug = 'nijeke-niyontron-korar-shokti';
    const existing = await LandingPage.findOne({ slug: defaultSlug });

    if (existing) {
      return res.json({ message: 'Initial eBook landing page already exists', landingPage: existing });
    }

    const ebookProduct = await Product.findOne({ isDigital: true });

    const seedData = {
      title: 'নিজেকে নিয়ন্ত্রণ করার শক্তি - বিশেষ অফার',
      slug: defaultSlug,
      product: ebookProduct ? ebookProduct._id : null,
      status: 'published',
      isDigital: true,
      allowCOD: false,
      themeColor: '#143D60',
      topNotice: {
        enabled: true,
        badge: '🔥 বিশেষ রিলিজ অফার!',
        text: 'আজকের অর্ডারে পাচ্ছেন ৬০% সরাসরি ছাড় • মাত্র ১২০ টাকায় সম্পূর্ণ ই-বুক লাইফটাইম অ্যাক্সেস!',
        deadlineHours: 6,
      },
      hero: {
        badge: '⚡ আত্মউন্নয়ন ও মানসিক শক্তি বৃদ্ধির এক্সক্লুসিভ গাইড',
        headline: 'নিজের মন ও অলসতাকে জয় করে গড়ে তুলুন অটুট আত্মনিয়ন্ত্রণ',
        subheadline: 'মোবাইল আসক্তি, সময় অপচয় এবং অতিরিক্ত চিন্তা বন্ধ করে প্রতিদিনের লক্ষ্য অর্জনে নিজের সেরা রূপ বের করে আনার কার্যকর ব্যবহারিক ফর্মুলা।',
        tagline: 'নিজেকে বদলান, জীবন বদলে যাবে',
        author: 'ইয়াহইয়া হোসাইন কবির',
        format: 'ডিজিটাল ই-বুক (ইন-অ্যাপ লাইভ রিডার + লাইফটাইম অ্যাক্সেস)',
        regularPrice: 300,
        discountPrice: 120,
        discountPercent: 60,
        heroImage: '/ebook_cover_official.webp',
        ctaButtonText: '⚡ এখনই মাত্র ১২০ টাকায় ই-বুকটি সংগ্রহ করুন',
        secondaryCtaText: '📑 সূচিপত্র ও বিস্তারিত দেখুন',
        trustBadges: [
          { text: 'ইনস্ট্যান্ট ডিজিটাল ডেলিভারি', icon: '⚡' },
          { text: 'মোবাইল ও পিসিতে পড়ার সুবিধা', icon: '📱' },
          { text: '১০০% সন্তুষ্টির নিশ্চয়তা', icon: '🔒' }
        ]
      },
      painPoints: {
        enabled: true,
        badge: '⚠️ আপনি কি এই সমস্যাগুলোর মুখোমুখি হচ্ছেন?',
        headline: 'কেন প্রতিদিন চেষ্টা করেও আপনি নিজের ওপর নিয়ন্ত্রণ হারিয়ে ফেলছেন?',
        subheadline: 'সফল হতে চান কিন্তু প্রতিদিন এই বাজে অভ্যাসগুলো আপনার সময় ও মেধা নষ্ট করছে?',
        items: [
          {
            title: 'মোবাইলের অন্তহীন স্ক্রোলিং',
            description: 'সোশ্যাল মিডিয়া, রিলস ও অপ্রয়োজনীয় নোটিফিকেশনে ঘণ্টার পর ঘণ্টা সময় নষ্ট হয়ে যাচ্ছে।',
            icon: '📵'
          },
          {
            title: 'প্রোকাস্টিনেশন বা কাজে দীর্ঘসূত্রতা',
            description: '"কাল থেকে শুরু করব"—এই বলে গুরুত্বপূর্ণ কাজগুলো বারবার পিছিয়ে দেওয়া।',
            icon: '⏳'
          },
          {
            title: 'ফোকাস ধরে রাখতে না পারা',
            description: 'পড়াশোনা বা কাজে বসলেই মন অন্যদিকে চলে যায় এবং মনসংযোগ বিচ্ছিন্ন হয়।',
            icon: '🧠'
          },
          {
            title: 'দিনশেষে অপরাধবোধ ও মানসিক ক্লান্তি',
            description: 'সারাদিন ব্যস্ত থাকার পরেও কোনো বাস্তব অগ্রগতি না থাকা এবং আত্মবিশ্বাস কমে যাওয়া।',
            icon: '😔'
          }
        ]
      },
      transformation: {
        enabled: true,
        badge: '💡 এই বইটি থেকে আপনি যা শিখবেন',
        headline: 'কীভাবে এই বইটি আপনার জীবন ও অভ্যাসে ইতিবাচক পরিবর্তন আনবে?',
        subheadline: 'কেবল তাত্ত্বিক কথা নয়, প্রতিদিনের জীবনে প্রয়োগযোগ্য বিজ্ঞানভিত্তিক ও বাস্তবসম্মত কৌশল।',
        benefits: [
          {
            title: 'দৃঢ় ইচ্ছাশক্তি ও আত্মনিয়ন্ত্রণ',
            desc: 'মন যা চায় তার কাছে পরাস্ত না হয়ে যা করা প্রয়োজন তা তাৎক্ষণিক করার অটল অভ্যাস গড়ে তুলবেন।',
            icon: '🎯'
          },
          {
            title: 'ডিজিটাল ডিস্ট্র্যাকশন মুক্ত জীবন',
            desc: 'মোবাইল ও সোশ্যাল মিডিয়ার আসক্তি ভেঙে প্রতিদিন অতিরিক্ত ৩-৪ ঘণ্টা প্রোডাক্টিভ সময় বের করবেন।',
            icon: '🛡️'
          },
          {
            title: 'সময় ও কাজের নিখুঁত ব্যবস্থাপনা',
            desc: 'কোন কাজ আগে করবেন আর কোন কাজ বাদ দেবেন—তার স্পষ্ট প্রায়োগিক ফ্রেমওয়ার্ক শিখবেন।',
            icon: '⏱️'
          },
          {
            title: 'উদ্বেগ ও অতিরিক্ত চিন্তা থেকে মুক্তি',
            desc: 'মনের ভেতরের নেতিবাচক চিন্তা শান্ত রেখে যে কোনো পরিস্থিতিতে মানসিক স্থিতি ধরে রাখার কৌশল।',
            icon: '🧘'
          },
          {
            title: 'দীর্ঘমেয়াদী লক্ষ্য পূরণের ধারাবাহিকতা',
            desc: 'কাজের উৎসাহ হারিয়ে গেলেও প্রতিদিন নিয়মমাফিক কাজের ধারাবাহিকতা বজায় রাখার সাইকোলজি।',
            icon: '🚀'
          },
          {
            title: 'উচ্চ আত্মবিশ্বাস ও মানসিক স্পষ্টতা',
            desc: 'নিজের সিদ্ধান্তের ওপর পূর্ণ আস্থা তৈরি এবং যেকোনো লক্ষ্য অর্জনে দৃঢ় মানসিকতা সৃষ্টি।',
            icon: '💎'
          }
        ]
      },
      chaptersSection: {
        enabled: true,
        badge: '📚 বইয়ের সূচিপত্র ও বিশদ বিবরণ',
        headline: 'এই বইটিতে যা যা অধ্যায় সাজানো হয়েছে',
        subheadline: 'প্রতিটি অধ্যায় বাস্তব উদাহরণের সাথে অত্যন্ত সহজ-সরল ভাষায় লিখিত।',
        chapters: [
          {
            number: '০১',
            title: 'লেখকের কথা',
            description: 'বইটি রচনার মূল প্রেক্ষাপট এবং কীভাবে পাঠক এই বইয়ের নির্দেশনাগুলো নিজের বাস্তব জীবনে বাস্তবায়ন করবেন তার একটি আন্তরিক দিকনির্দেশনা।'
          },
          {
            number: '০২',
            title: 'ভূমিকা',
            description: 'আধুনিক যুগে মানুষের আত্মনিয়ন্ত্রণ হারানোর পেছনের মূল মনস্তাত্ত্বিক কারণসমূহ এবং নিজের জীবনকে নতুনভাবে সাজানোর রোডম্যাপ।'
          },
          {
            number: '০৩',
            title: 'প্রথম অধ্যায়: আত্মনিয়ন্ত্রণের ভিত্তি ও মন নিয়ন্ত্রণ',
            description: 'নিজেকে নিয়ন্ত্রণ করার মূল রহস্য, নিজের ভেতরের দ্বিধাদ্বন্দ্ব জয় এবং মনের রাশ নিজের হাতে নেওয়ার পরীক্ষিত উপায়।',
            subChapters: [
              'নিজেকে নিয়ন্ত্রণ করা বলতে কী বোঝায়?',
              'আপনার সবচেয়ে বড় যুদ্ধ-নিজের সঙ্গে',
              'মনকে নিয়ন্ত্রণ করার বিজ্ঞানভিত্তিক শক্তি'
            ]
          },
          {
            number: '০৪',
            title: 'দ্বিতীয় অধ্যায়: সময় ও প্রযুক্তির সঠিক নিয়ন্ত্রণ',
            description: 'প্রতিদিনের সময়কে সর্বোচ্চ কার্যকরভাবে ব্যবহার করা এবং স্মার্টফোনের আসক্তি ভেঙে নিজের লক্ষ্যে অটল থাকার কৌশল।',
            subChapters: [
              'সময়কে নিয়ন্ত্রণ করার বৈপ্লবিক কৌশল',
              'মোবাইল ও সামাজিক যোগাযোগমাধ্যমের দাস না হয়ে মালিক হওয়ার উপায়'
            ]
          }
        ]
      },
      targetAudience: {
        enabled: true,
        badge: '👥 বইটি কাদের জন্য তৈরি?',
        headline: 'কাদের জন্য এই বইটি পড়া অত্যন্ত জরুরি?',
        audiences: [
          {
            title: 'শিক্ষার্থী ও চাকরিপ্রত্যাশী',
            desc: 'যাঁরা পড়াশোনায় গভীর মনোযোগ তৈরি করতে চান এবং পরীক্ষার জন্য সময়কে সর্বোচ্চ কাজে লাগাতে চান।'
          },
          {
            title: 'কর্মজীবী ও ফ্রিল্যান্সার',
            desc: 'যাঁরা কাজের মাঝে বারবার মনোযোগ হারিয়ে ফেলেন এবং প্রোডাক্টিভিটি দ্বিগুণ করতে চান।'
          },
          {
            title: 'উদ্যোক্তা ও ব্যবসায়ী',
            desc: 'যাঁরা সঠিক সিদ্ধান্ত গ্রহণ, মানসিক দৃঢ়তা এবং কাজের ধারাবাহিকতা ধরে রাখতে চান।'
          },
          {
            title: 'ব্যক্তিগত উন্নয়নকামী যে কেউ',
            desc: 'যাঁরা অলসতা, মোবাইল আসক্তি এবং বাজে অভ্যাস থেকে চিরতরে বের হয়ে আসতে চান।'
          }
        ]
      },
      features: {
        enabled: true,
        badge: '✨ আপনার ডিজিটাল পড়ার অভিজ্ঞতা',
        headline: 'ই-বুকটি যেভাবে সহজেই পড়তে পারবেন',
        items: [
          {
            title: 'ইনস্ট্যান্ট লাইভ অ্যাক্সেস',
            desc: 'পেমেন্ট সম্পন্ন হওয়ার সাথে সাথে কোনো অপেক্ষা ছাড়াই আপনার অ্যাকাউন্টে রিডিং অপশন চালু হবে।',
            icon: '⚡'
          },
          {
            title: 'ইন-অ্যাপ স্মার্ট রিডার',
            desc: 'ডার্ক মোড, ফন্ট বড়-ছোট করা এবং স্বয়ংক্রিয় শেষ পড়া অবস্থান মনে রাখার আধুনিক সুবিধা।',
            icon: '📖'
          },
          {
            title: 'মোবাইল, ট্যাব ও ল্যাপটপে সাপোর্ট',
            desc: 'যেকোনো ডিভাইসের ব্রাউজার বা অ্যাপ থেকে যেকোনো সময় যেকোনো জায়গা থেকে পড়ার স্বাধীনতা।',
            icon: '💻'
          },
          {
            title: 'লাইফটাইম আনলিমিটেড ভ্যালিডিটি',
            desc: 'একবার সংগ্রহ করলেই আজীবন যেকোনো সময় বইটিতে প্রবেশ করে পড়া যাবে।',
            icon: '♾️'
          }
        ]
      },
      authorSection: {
        enabled: true,
        badge: '✍️ লেখকের পক্ষ থেকে বার্তা',
        headline: 'লেখক: ইয়াহইয়া হোসাইন কবির',
        message: 'এই বইটি এমনভাবে লেখা হয়েছে যেন যে কেউ এটি পড়ে তাৎক্ষণিকভাবে নিজের জীবনে প্রয়োগ করতে পারে। আপনার সময়, মেধা এবং আত্মনিয়ন্ত্রণকে একটি শক্তিশালী স্তরে নিয়ে যাওয়াই এই বইয়ের একমাত্র উদ্দেশ্য।',
        guarantee: '১০০% সন্তুষ্টির নিশ্চয়তা এবং ডিজিটাল ডেলিভারির পূর্ণ নিরাপত্তা।'
      },
      faqs: [
        {
          q: 'পেমেন্ট করার পর আমি কীভাবে বইটি পাব?',
          a: 'পেমেন্ট ভেরিফাই হওয়ার সাথে সাথেই আপনার অ্যাকাউন্টে বইটি সক্রিয় হয়ে যাবে। আপনি সরাসরি মোবাইল বা কম্পিউটার থেকে নুসহাট রিডারে লগইন করে পড়তে পারবেন।'
        },
        {
          q: 'বইটি পড়তে কি সবসময় ইন্টারনেট কানেকশন প্রয়োজন হবে?',
          a: 'রিডারে অফলাইন ডাউনলোড ফিচারের মাধ্যমে বইটি আপনার ডিভাইসে সেভ করে অফলাইনেও যে কোনো সময় পড়া যাবে।'
        },
        {
          q: 'আমি কীভাবে পেমেন্ট করব?',
          a: 'আপনি বিকাশ (bKash), নগদ (Nagad), রকেট (Rocket) অথবা কার্ড/অনলাইন পেমেন্ট পদ্ধতির মাধ্যমে সহজেই মাত্র ১২০ টাকায় অর্ডার করতে পারবেন।'
        },
        {
          q: 'বইটির কি কোনো প্রিন্টেড বা হার্ডকপি ভার্সন আছে?',
          a: 'এটি একটি সম্পূর্ণ ডিজিটাল ইন্টারঅ্যাক্টিভ ই-বুক, যা আধুনিক পাঠকবান্ধব ফিচার সমৃদ্ধ ডিজিটাল রিডারে পড়ার জন্য বিশেষভাবে তৈরি।'
        },
        {
          q: 'অর্ডার করতে গিয়ে সমস্যা হলে কার সাথে যোগাযোগ করব?',
          a: 'যেকোনো প্রয়োজনে আমাদের মোবাইল নম্বর ০১৭৩৭২২৪১৪০ অথবা হোয়াটসঅ্যাপে সরাসরি মেসেজ দিয়ে তাৎক্ষণিক সাহায্য পাবেন।'
        }
      ],
      support: {
        phone: '01737224140',
        whatsapp: '01737224140',
        email: 'myahyabd20@gmail.com',
        bkashNumber: '01737224140',
        nagadNumber: '01737224140',
        rocketNumber: '01737224140',
        guaranteeText: '১০০% সন্তুষ্টির নিশ্চয়তা ও সার্বক্ষণিক ডেডিকেটেড গ্রাহক সহায়তা।'
      },
      createdBy: req.user.id,
    };

    const created = await LandingPage.create(seedData);
    res.status(201).json({ message: 'Seed landing page created successfully', landingPage: created });
  } catch (error) {
    console.error('Error seeding landing page:', error);
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
