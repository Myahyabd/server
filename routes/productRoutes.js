const express = require('express');

const router = express.Router();

const Product = require('../models/Product');

const protect = require('../middleware/authMiddleware');

const { adminOrModerator, adminOnly } = require('../middleware/roleMiddleware');

const calculateBundleStockFromObj = (pObj) => {
  if (pObj.isBundle && pObj.bundleItems && pObj.bundleItems.length > 0) {
    let minStock = Infinity;
    for (const item of pObj.bundleItems) {
      const compProduct = item.product;
      if (!compProduct) {
        minStock = 0;
        break;
      }
      let compStock = 0;
      if (item.variant) {
        const variant = compProduct.variants && compProduct.variants.find(v => v.name === item.variant);
        compStock = variant ? (variant.stock || 0) : 0;
      } else {
        compStock = compProduct.stock || 0;
      }
      const possibleBundles = Math.floor(compStock / (item.qty || 1));
      if (possibleBundles < minStock) {
        minStock = possibleBundles;
      }
    }
    pObj.stock = minStock === Infinity ? 0 : minStock;
  }
  return pObj;
};

// ==============================
// ADD PRODUCT
// ==============================
router.post(
  '/',

  protect,
  adminOrModerator,

  async (req, res) => {
    try {
      const sanitizedBody = {
        ...req.body,
        price: req.body.price === '' ? 0 : Number(req.body.price || 0),
        salePrice: req.body.salePrice === '' ? 0 : Number(req.body.salePrice || 0),
        discount: req.body.discount === '' ? 0 : Number(req.body.discount || 0),
        moderatorPrice: req.body.moderatorPrice === '' ? 0 : Number(req.body.moderatorPrice || 0),
        resellerPrice: req.body.resellerPrice === '' ? 0 : Number(req.body.resellerPrice || 0),
        vipPrice: req.body.vipPrice === '' ? 0 : Number(req.body.vipPrice || 0),
        wholesalePrice: req.body.wholesalePrice === '' ? 0 : Number(req.body.wholesalePrice || 0),
        buyingPrice: req.body.buyingPrice === '' ? 0 : Number(req.body.buyingPrice || 0),
        landedCost: req.body.landedCost === '' ? 0 : Number(req.body.landedCost || 0),
        stock: req.body.isDigital ? 999999 : (req.body.stock === '' ? 0 : Number(req.body.stock || 0)),
        bundleItems: Array.isArray(req.body.bundleItems) ? req.body.bundleItems.filter(b => b && b.product) : [],
        chapters: Array.isArray(req.body.chapters) ? req.body.chapters.map(c => ({
          title: c.title || '',
          content: c.content || '',
          subChapters: Array.isArray(c.subChapters) ? c.subChapters.map(sc => ({
            title: sc.title || '',
            content: sc.content || ''
          })) : []
        })) : [],
        createdBy: req.user.id,
      };

      const product = await Product.create(sanitizedBody);

      res.status(201).json(product);
    } catch (error) {
      console.error('Error creating product:', error);
      res.status(500).json({
        message: error.message,
      });
    }
  },
);

// ==============================
// CREATE REVIEW
// ==============================
router.post(
  '/:id/reviews',

  protect,

  async (req, res) => {
    try {
      const { rating, comment } = req.body;

      const product = await Product.findById(req.params.id);

      if (!product) {
        return res.status(404).json({
          message: 'Product not found',
        });
      }

      // CHECK EXISTING REVIEW
      const alreadyReviewed = product.reviews.find(
        review => review.user.toString() === req.user.id,
      );

      if (alreadyReviewed) {
        return res.status(400).json({
          message: 'Product already reviewed',
        });
      }

      // NEW REVIEW
      const review = {
        user: req.user.id,

        name: req.user.name,

        rating: Number(rating),

        comment,
      };

      // PUSH REVIEW
      product.reviews.push(review);

      // TOTAL REVIEWS
      product.numReviews = product.reviews.length;

      // CALCULATE RATING
      product.rating =
        product.reviews.reduce(
          (acc, item) => item.rating + acc,

          0,
        ) / product.reviews.length;

      await product.save();

      res.status(201).json({
        message: 'Review added',
      });
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  },
);

// ==============================
// GET SEARCH SUGGESTIONS (Autocomplete / Instant Search)
// ==============================
router.get(
  '/search/suggestions',
  async (req, res) => {
    try {
      const query = req.query.q || '';
      if (!query.trim()) {
        const popular = await Product.find({
          $and: [
            {
              $or: [
                { hasVariants: false, stock: { $gt: 0 } },
                { hasVariants: true, 'variants.stock': { $gt: 0 } }
              ]
            },
            {
              $or: [
                { price: { $gt: 0 } },
                { salePrice: { $gt: 0 } }
              ]
            }
          ]
        }).sort({ rating: -1, numReviews: -1 }).limit(6);
        return res.json(popular);
      }

      const regex = new RegExp(query, 'i');
      const products = await Product.find({
        $and: [
          {
            $or: [
              { name: regex },
              { category: regex },
              { shortDesc: regex }
            ]
          },
          {
            $or: [
              { hasVariants: false, stock: { $gt: 0 } },
              { hasVariants: true, 'variants.stock': { $gt: 0 } }
            ]
          },
          {
            $or: [
              { price: { $gt: 0 } },
              { salePrice: { $gt: 0 } }
            ]
          }
        ]
      })
      .select('name images price salePrice rating category')
      .limit(8);

      res.json(products);
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  }
);

// ==============================
// GET ALL UNIQUE CATEGORIES
// ==============================
router.get(
  '/categories',

  async (req, res) => {
    try {
      const Order = require('../models/Order');
      const rawCategories = await Product.distinct('category');
      
      // Split by comma, trim, filter unique
      const categoriesSet = new Set();
      rawCategories.forEach(cat => {
        if (cat !== null && cat !== undefined) {
          const catStr = String(cat);
          catStr.split(',').forEach(c => {
            const trimmed = c.trim();
            if (trimmed) categoriesSet.add(trimmed);
          });
        }
      });
      const categories = Array.from(categoriesSet);

      // Get non-cancelled orders to aggregate sales volume
      const orders = await Order.find({ status: { $ne: 'Cancelled' } }).select('orderItems');

      // Map product IDs to their categories
      const products = await Product.find({}).select('category');
      const productCategoryMap = {};
      products.forEach(p => {
        if (p.category !== null && p.category !== undefined) {
          productCategoryMap[p._id.toString()] = String(p.category);
        }
      });

      // Sum quantities sold for each category
      const salesCounts = {};
      categories.forEach(cat => {
        salesCounts[cat] = 0;
      });

      orders.forEach(order => {
        if (order.orderItems) {
          order.orderItems.forEach(item => {
            const catStr = productCategoryMap[item.product?.toString()];
            if (catStr) {
              catStr.split(',').forEach(c => {
                const cat = c.trim();
                if (cat && salesCounts[cat] !== undefined) {
                  salesCounts[cat] += (item.qty || 0);
                }
              });
            }
          });
        }
      });

      // Sort categories descending by sales volume
      categories.sort((a, b) => salesCounts[b] - salesCounts[a]);

      res.json(categories);
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  },
);

// ==============================
// GET SINGLE PRODUCT
// ==============================
router.get(
  '/:id',

  protect.optionalProtect,

  async (req, res) => {
    try {
      const product = await Product.findById(req.params.id).populate('bundleItems.product');

      if (!product) {
        return res.status(404).json({
          message: 'Product not found',
        });
      }

      const isStaff = req.user && (req.user.role === 'admin' || req.user.role === 'moderator');
      const isAdminPanel = req.query.adminPanel === 'true' && isStaff;

      // If not fetched in admin panel context and product has no valid price, return 404
      if (!isAdminPanel && (product.price <= 0 && (!product.salePrice || product.salePrice <= 0))) {
        return res.status(404).json({
          message: 'Product not found',
        });
      }

      const productObj = calculateBundleStockFromObj(product.toObject());

      if (!isStaff) {
        delete productObj.moderatorPrice;
        delete productObj.buyingPrice;
        delete productObj.landedCost;
        if (productObj.variants) {
          productObj.variants.forEach(v => {
            delete v.moderatorPrice;
            delete v.buyingPrice;
            delete v.landedCost;
          });
        }
      }
      const isReseller = req.user && req.user.role === 'reseller';
      if (!isStaff && !isReseller) {
        delete productObj.resellerPrice;
        if (productObj.variants) {
          productObj.variants.forEach(v => {
            delete v.resellerPrice;
          });
        }
      }

      res.json(productObj);
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  },
);

// ==============================
// GET ALL PRODUCTS
// ==============================
router.get(
  '/',

  protect.optionalProtect,

  async (req, res) => {
    try {
      // SEARCH
      const keyword = req.query.search
        ? {
            $or: [
              {
                name: {
                  $regex: req.query.search,
                  $options: 'i',
                },
              },
              {
                brand: {
                  $regex: req.query.search,
                  $options: 'i',
                },
              },
              {
                keywords: {
                  $regex: req.query.search,
                  $options: 'i',
                },
              },
            ],
          }
        : {};

      // CATEGORY FILTER
      const categoryFilter = req.query.category
        ? {
            category: { $regex: new RegExp('(^|,)\\s*' + req.query.category.trim().replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&') + '\\s*($|,)', 'i') }
          }
        : {};

      // PRICE FILTER
      const priceFilter = {};

      if (req.query.minPrice) {
        priceFilter.price = {
          ...priceFilter.price,

          $gte: Number(req.query.minPrice),
        };
      }

      if (req.query.maxPrice) {
        priceFilter.price = {
          ...priceFilter.price,

          $lte: Number(req.query.maxPrice),
        };
      }

      const isStaff = req.user && (req.user.role === 'admin' || req.user.role === 'moderator');
      const isAdminPanel = req.query.adminPanel === 'true' && isStaff;

      const stockFilter = isAdminPanel
        ? {}
        : {
            $or: [
              { hasVariants: false, stock: { $gt: 0 } },
              { hasVariants: true, 'variants.stock': { $gt: 0 } }
            ]
          };

      const priceValidationFilter = isAdminPanel
        ? {}
        : {
            $or: [
              { price: { $gt: 0 } },
              { salePrice: { $gt: 0 } }
            ]
          };

      const isBundleFilter = req.query.isBundle !== undefined
        ? (req.query.isBundle === 'true' ? { isBundle: true } : { isBundle: { $ne: true } })
        : {};

      // BEST SELLING SORT OPTION
      if (req.query.sort === 'best-selling') {
        const Order = require('../models/Order');
        const salesData = await Order.aggregate([
          { $match: { status: { $ne: 'Cancelled' } } },
          { $unwind: '$orderItems' },
          {
            $group: {
              _id: '$orderItems.product',
              totalSold: { $sum: '$orderItems.qty' }
            }
          },
          { $sort: { totalSold: -1 } }
        ]);

        const soldProductIds = salesData.map(item => item._id ? item._id.toString() : '');

        // Fetch all matching products
        const matchingProducts = await Product.find({
          ...keyword,
          ...categoryFilter,
          ...priceFilter,
          ...stockFilter,
          ...priceValidationFilter,
          ...isBundleFilter,
        }).populate('bundleItems.product');

        // Map by ID
        const productMap = {};
        matchingProducts.forEach(p => {
          productMap[p._id.toString()] = p;
        });

        // Order them by sales count
        const sortedProducts = [];
        soldProductIds.forEach(id => {
          if (id && productMap[id]) {
            sortedProducts.push(productMap[id]);
            delete productMap[id];
          }
        });

        // Append remaining products sorted by createdAt desc
        const remainingProducts = Object.values(productMap).sort((a, b) => b.createdAt - a.createdAt);
        const allSorted = [...sortedProducts, ...remainingProducts];

        // Pagination
        const nopage = req.query.nopage === 'true' || isAdminPanel;
        const pageSize = 12;
        const page = Number(req.query.page) || 1;

        let paginatedProducts = allSorted;
        if (!nopage) {
          paginatedProducts = allSorted.slice((page - 1) * pageSize, page * pageSize);
        }

        const sanitizedProducts = paginatedProducts.map(p => {
          const pObj = calculateBundleStockFromObj(p.toObject());
          if (!isStaff) {
            delete pObj.moderatorPrice;
            delete pObj.buyingPrice;
            delete pObj.landedCost;
            if (pObj.variants) {
              pObj.variants.forEach(v => {
                delete v.moderatorPrice;
                delete v.buyingPrice;
                delete v.landedCost;
              });
            }
          }
          const isReseller = req.user && req.user.role === 'reseller';
          if (!isStaff && !isReseller) {
            delete pObj.resellerPrice;
            if (pObj.variants) {
              pObj.variants.forEach(v => {
                delete v.resellerPrice;
              });
            }
          }
          return pObj;
        });

        return res.json({
          products: sanitizedProducts,
          page,
          pages: Math.ceil(allSorted.length / pageSize),
        });
      }


      // PAGINATION
      const nopage = req.query.nopage === 'true' || isAdminPanel;
      const pageSize = 12;
      const page = Number(req.query.page) || 1;

      // TOTAL COUNT
      const count = await Product.countDocuments({
        ...keyword,
        ...categoryFilter,
        ...priceFilter,
        ...stockFilter,
        ...priceValidationFilter,
        ...isBundleFilter,
      });

      // PRODUCTS
      let query = Product.find({
        ...keyword,
        ...categoryFilter,
        ...priceFilter,
        ...stockFilter,
        ...priceValidationFilter,
        ...isBundleFilter,
      }).populate('bundleItems.product');

      if (!nopage) {
        query = query.limit(pageSize).skip(pageSize * (page - 1));
      }

      const products = await query.sort({
        createdAt: -1,
      });

      const sanitizedProducts = products.map(p => {
        const pObj = calculateBundleStockFromObj(p.toObject());
        if (!isStaff) {
          delete pObj.moderatorPrice;
          delete pObj.buyingPrice;
          delete pObj.landedCost;
          if (pObj.variants) {
            pObj.variants.forEach(v => {
              delete v.moderatorPrice;
              delete v.buyingPrice;
              delete v.landedCost;
            });
          }
        }
        const isReseller = req.user && req.user.role === 'reseller';
        if (!isStaff && !isReseller) {
          delete pObj.resellerPrice;
          if (pObj.variants) {
            pObj.variants.forEach(v => {
              delete v.resellerPrice;
            });
          }
        }
        return pObj;
      });

      res.json({
        products: sanitizedProducts,

        page,

        pages: Math.ceil(count / pageSize),
      });
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  },
);

// ==============================
// DELETE PRODUCT
// ==============================
router.delete(
  '/:id',

  protect,
  adminOnly,

  async (req, res) => {
    try {
      const product = await Product.findById(req.params.id);

      if (!product) {
        return res.status(404).json({
          message: 'Product not found',
        });
      }

      await product.deleteOne();

      res.json({
        message: 'Product deleted',
      });
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  },
);

// ==============================
// UPDATE PRODUCT
// ==============================
router.put(
  '/:id',

  protect,
  adminOrModerator,

  async (req, res) => {
    try {
      const product = await Product.findById(req.params.id);

      if (!product) {
        return res.status(404).json({
          message: 'Product not found',
        });
      }

      if (req.body.name !== undefined) product.name = req.body.name;
      if (req.body.images !== undefined) product.images = req.body.images;
      if (req.body.affiliateImages !== undefined) product.affiliateImages = req.body.affiliateImages;

      if (req.body.price !== undefined) product.price = req.body.price === '' ? 0 : Number(req.body.price);
      if (req.body.discount !== undefined) product.discount = req.body.discount === '' ? 0 : Number(req.body.discount);
      if (req.body.discount !== undefined) {
        product.salePrice = Number(product.discount) > 0
          ? Math.round(Number(product.price) - (Number(product.price) * Number(product.discount) / 100))
          : (req.body.salePrice === '' ? 0 : Number(req.body.salePrice || 0));
      } else if (req.body.salePrice !== undefined) {
        product.salePrice = req.body.salePrice === '' ? 0 : Number(req.body.salePrice);
      }

      if (req.body.moderatorPrice !== undefined) product.moderatorPrice = req.body.moderatorPrice === '' ? 0 : Number(req.body.moderatorPrice);
      if (req.body.resellerPrice !== undefined) product.resellerPrice = req.body.resellerPrice === '' ? 0 : Number(req.body.resellerPrice);
      if (req.body.vipPrice !== undefined) product.vipPrice = req.body.vipPrice === '' ? 0 : Number(req.body.vipPrice);
      if (req.body.wholesalePrice !== undefined) product.wholesalePrice = req.body.wholesalePrice === '' ? 0 : Number(req.body.wholesalePrice);
      if (req.body.buyingPrice !== undefined) product.buyingPrice = req.body.buyingPrice === '' ? 0 : Number(req.body.buyingPrice);
      if (req.body.landedCost !== undefined) product.landedCost = req.body.landedCost === '' ? 0 : Number(req.body.landedCost);

      if (req.body.shortDesc !== undefined) product.shortDesc = req.body.shortDesc;
      if (req.body.fullDesc !== undefined) product.fullDesc = req.body.fullDesc;
      if (req.body.category !== undefined) product.category = req.body.category;
      if (req.body.keywords !== undefined) product.keywords = req.body.keywords;
      if (req.body.brand !== undefined) product.brand = req.body.brand;
      if (req.body.stock !== undefined) product.stock = req.body.isDigital ? 999999 : (req.body.stock === '' ? 0 : Number(req.body.stock));

      if (req.body.hasVariants !== undefined) product.hasVariants = req.body.hasVariants;
      if (req.body.variants !== undefined) product.variants = req.body.variants;

      if (req.body.isBundle !== undefined) product.isBundle = req.body.isBundle;
      if (req.body.bundleItems !== undefined) {
        product.bundleItems = Array.isArray(req.body.bundleItems)
          ? req.body.bundleItems.filter(b => b && b.product)
          : [];
      }

      if (req.body.isDigital !== undefined) product.isDigital = req.body.isDigital;
      if (req.body.digitalType !== undefined) product.digitalType = req.body.digitalType;
      if (req.body.pdfUrl !== undefined) product.pdfUrl = req.body.pdfUrl;

      if (req.body.chapters !== undefined) {
        product.chapters = Array.isArray(req.body.chapters)
          ? req.body.chapters.map(c => ({
              title: c.title || '',
              content: c.content || '',
              subChapters: Array.isArray(c.subChapters)
                ? c.subChapters.map(sc => ({
                    title: sc.title || '',
                    content: sc.content || ''
                  }))
                : []
            }))
          : [];
      }

      const updatedProduct = await product.save();

      res.json(updatedProduct);
    } catch (error) {
      console.error('Error updating product:', error);
      res.status(500).json({
        message: error.message || 'Server error updating product',
      });
    }
  },
);

// ==============================
// GET DYNAMIC SITEMAP.XML
// ==============================
router.get('/sitemap/xml', async (req, res) => {
  try {
    // Fetch all products that have a valid price (are not draft/hidden)
    const products = await Product.find({
      $or: [
        { price: { $gt: 0 } },
        { salePrice: { $gt: 0 } }
      ]
    }).select('_id updatedAt');

    const categories = await Product.distinct('category', {
      $or: [
        { price: { $gt: 0 } },
        { salePrice: { $gt: 0 } }
      ]
    });

    const domain = 'https://nushaat.com'; // Default domain

    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;

    // Static main urls
    const staticPages = [
      { path: '/', priority: '1.0', changefreq: 'daily' },
      { path: '/shop', priority: '0.9', changefreq: 'daily' },
      { path: '/cart', priority: '0.7', changefreq: 'monthly' }
    ];

    staticPages.forEach(p => {
      xml += `  <url>\n`;
      xml += `    <loc>${domain}${p.path}</loc>\n`;
      xml += `    <changefreq>${p.changefreq}</changefreq>\n`;
      xml += `    <priority>${p.priority}</priority>\n`;
      xml += `  </url>\n`;
    });

    // Category pages
    categories.forEach(cat => {
      xml += `  <url>\n`;
      xml += `    <loc>${domain}/shop?category=${encodeURIComponent(cat)}</loc>\n`;
      xml += `    <changefreq>weekly</changefreq>\n`;
      xml += `    <priority>0.8</priority>\n`;
      xml += `  </url>\n`;
    });

    // Product detail pages
    products.forEach(p => {
      xml += `  <url>\n`;
      xml += `    <loc>${domain}/product/${p._id}</loc>\n`;
      xml += `    <lastmod>${new Date(p.updatedAt).toISOString().split('T')[0]}</lastmod>\n`;
      xml += `    <changefreq>weekly</changefreq>\n`;
      xml += `    <priority>0.7</priority>\n`;
      xml += `  </url>\n`;
    });

    xml += `</urlset>`;

    res.header('Content-Type', 'application/xml');
    res.send(xml);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ==============================
// GET ROBOTS.TXT
// ==============================
router.get('/robots/txt', async (req, res) => {
  const domain = 'https://nushaat.com';
  let robots = `User-agent: *\n`;
  robots += `Allow: /\n`;
  robots += `Disallow: /admin/\n`;
  robots += `Disallow: /moderator/\n`;
  robots += `Sitemap: ${domain}/api/products/sitemap/xml\n`;

  res.header('Content-Type', 'text/plain');
  res.send(robots);
});

// ===================================
// GET EBOOK DETAILS & VERIFY ACCESS
// ===================================
router.get('/:id/read', protect, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }
    if (!product.isDigital) {
      return res.status(400).json({ message: 'This product is not a digital product' });
    }

    // Admins and Moderators always have access
    const isStaff = req.user && (req.user.role === 'admin' || req.user.role === 'moderator');
    if (!isStaff) {
      const Order = require('../models/Order');
      const hasAccess = await Order.exists({
        user: req.user.id,
        paymentStatus: 'Paid',
        status: { $ne: 'Cancelled' },
        'orderItems.product': product._id
      });

      let hasPhoneAccess = false;
      if (!hasAccess && req.user.phone) {
        hasPhoneAccess = await Order.exists({
          'shippingAddress.phone': req.user.phone,
          paymentStatus: 'Paid',
          status: { $ne: 'Cancelled' },
          'orderItems.product': product._id
        });
      }

      if (!hasAccess && !hasPhoneAccess) {
        return res.status(403).json({ message: 'You do not have access to read this eBook. Please purchase it first.' });
      }
    }

    res.json({
      _id: product._id,
      name: product.name,
      images: product.images,
      digitalType: product.digitalType,
      pdfUrl: product.pdfUrl,
      chapters: product.chapters || []
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
