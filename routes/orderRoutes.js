const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const StockHistory = require('../models/StockHistory');
const Product = require('../models/Product');
const Coupon = require('../models/Coupon');
const User = require('../models/User');
const SystemSettings = require('../models/SystemSettings');
const protect = require('../middleware/authMiddleware');
const { adminOnly, adminOrModerator } = require('../middleware/roleMiddleware');
const WalletTransaction = require('../models/WalletTransaction');
const { sendNewOrderAlert } = require('../utils/sendEmail');
const { roundMoney } = require('../utils/money');

// HELPER: Stock transition manager on status change
const handleStockForStatusChange = async (order, oldStatus, newStatus) => {
  const stockRestoredStatuses = ['Cancelled', 'Returned', 'Exchange', 'Refunded'];
  const wasRestored = stockRestoredStatuses.includes(oldStatus);
  const isRestoredNow = stockRestoredStatuses.includes(newStatus);

  if (!wasRestored && isRestoredNow) {
    // Return items back to stock
    for (const item of order.orderItems) {
      const product = await Product.findById(item.product);
      if (!product) continue;
      
      if (product.isBundle) {
        for (const bundleItem of product.bundleItems) {
          const compProduct = await Product.findById(bundleItem.product);
          if (!compProduct) continue;
          
          const restoreQty = (bundleItem.qty || 1) * (item.qty || 1);
          let stockBefore = 0;
          
          if (bundleItem.variant) {
            const variant = compProduct.variants && compProduct.variants.find(v => v.name === bundleItem.variant);
            if (variant) {
              stockBefore = variant.stock || 0;
              variant.stock = (variant.stock || 0) + restoreQty;
            }
          } else {
            stockBefore = compProduct.stock || 0;
            compProduct.stock = (compProduct.stock || 0) + restoreQty;
          }
          
          compProduct.markModified('variants');
          await compProduct.save();
          
          const stockAfter = bundleItem.variant 
            ? ((compProduct.variants && compProduct.variants.find(v => v.name === bundleItem.variant)?.stock) ?? compProduct.stock ?? 0)
            : (compProduct.stock ?? 0);

          await StockHistory.create({
            product: compProduct._id,
            action: 'ORDER_RETURNED',
            quantity: restoreQty,
            stockBefore: stockBefore || 0,
            stockAfter: stockAfter || 0,
            note: `Bundle Component Restored: Component in bundle ${product.name} (Order ${order._id} status changed from ${oldStatus} to ${newStatus})`
          });
        }
      } else {
        let stockBefore = 0;
        if (item.variant) {
          const variant = product.variants && product.variants.find(v => v.name === item.variant);
          if (variant) {
            stockBefore = variant.stock || 0;
            variant.stock = (variant.stock || 0) + (item.qty || 0);
          } else {
            stockBefore = product.stock || 0;
            product.stock = (product.stock || 0) + (item.qty || 0);
          }
        } else {
          stockBefore = product.stock || 0;
          product.stock = (product.stock || 0) + (item.qty || 0);
        }
        product.markModified('variants');
        await product.save();

        const stockAfter = item.variant 
          ? ((product.variants && product.variants.find(v => v.name === item.variant)?.stock) ?? product.stock ?? 0)
          : (product.stock ?? 0);

        await StockHistory.create({
          product: item.product,
          action: 'ORDER_RETURNED',
          quantity: item.qty || 0,
          stockBefore: stockBefore || 0,
          stockAfter: stockAfter || 0,
          note: `Order ${order._id} status changed from ${oldStatus} to ${newStatus}`
        });
      }
    }
  } else if (wasRestored && !isRestoredNow) {
    // Deduct items from stock again (e.g. from Cancelled to Confirmed)
    for (const item of order.orderItems) {
      const product = await Product.findById(item.product);
      if (!product) continue;
      
      if (product.isBundle) {
        for (const bundleItem of product.bundleItems) {
          const compProduct = await Product.findById(bundleItem.product);
          if (!compProduct) continue;
          
          const deductQty = (bundleItem.qty || 1) * (item.qty || 1);
          let stockBefore = 0;
          
          if (bundleItem.variant) {
            const variant = compProduct.variants && compProduct.variants.find(v => v.name === bundleItem.variant);
            if (variant) {
              stockBefore = variant.stock || 0;
              variant.stock = (variant.stock || 0) - deductQty;
            }
          } else {
            stockBefore = compProduct.stock || 0;
            compProduct.stock = (compProduct.stock || 0) - deductQty;
          }
          
          compProduct.markModified('variants');
          await compProduct.save();
          
          const stockAfter = bundleItem.variant 
            ? ((compProduct.variants && compProduct.variants.find(v => v.name === bundleItem.variant)?.stock) ?? compProduct.stock ?? 0)
            : (compProduct.stock ?? 0);

          await StockHistory.create({
            product: compProduct._id,
            action: 'ORDER_CREATED',
            quantity: deductQty,
            stockBefore: stockBefore || 0,
            stockAfter: stockAfter || 0,
            note: `Bundle Component Deducted: Component in bundle ${product.name} (Order ${order._id} status changed from ${oldStatus} to ${newStatus})`
          });
        }
      } else {
        let stockBefore = 0;
        if (item.variant) {
          const variant = product.variants && product.variants.find(v => v.name === item.variant);
          if (variant) {
            stockBefore = variant.stock || 0;
            variant.stock = (variant.stock || 0) - (item.qty || 0);
          } else {
            stockBefore = product.stock || 0;
            product.stock = (product.stock || 0) - (item.qty || 0);
          }
        } else {
          stockBefore = product.stock || 0;
          product.stock = (product.stock || 0) - (item.qty || 0);
        }
        product.markModified('variants');
        await product.save();

        const stockAfter = item.variant 
          ? ((product.variants && product.variants.find(v => v.name === item.variant)?.stock) ?? product.stock ?? 0)
          : (product.stock ?? 0);

        await StockHistory.create({
          product: item.product,
          action: 'ORDER_CREATED',
          quantity: item.qty || 0,
          stockBefore: stockBefore || 0,
          stockAfter: stockAfter || 0,
          note: `Order ${order._id} status changed from ${oldStatus} to ${newStatus}`
        });
      }
    }
  }
};

// ===================================
// GUEST CHECKOUT: PLACE ORDER INSTANTLY (No OTP)
// ===================================
router.post('/guest/place-order', async (req, res) => {
  try {
    const {
      fullName,
      email,
      orderItems,
      shippingAddress,
      paymentMethod,
      paymentDetails,
      couponCode,
      referralCode,
      isGift,
      giftDetails
    } = req.body;

    const phone = shippingAddress?.phone;
    if (!phone) {
      return res.status(400).json({ message: 'Phone number is required' });
    }

    // Find or create customer
    let user = await User.findOne({ phone });
    if (!user) {
      user = new User({
        name: fullName,
        phone,
        email: email || undefined,
        password: Math.random().toString(36).slice(-8), // temporary placeholder password
        role: 'customer',
        isVerified: true,
      });
      await user.save();
    } else {
      user.name = fullName;
      if (email) {
        user.email = email;
      }
      await user.save();
    }

    if (!orderItems || orderItems.length === 0) {
      return res.status(400).json({ message: 'No order items' });
    }

    // Lookup moderator/reseller first
    let moderator = null;
    if (referralCode) {
      moderator = await User.findOne({
        referralCode: referralCode.toUpperCase(),
        role: { $in: ['admin', 'moderator', 'reseller'] }
      });
    }
    const isResellerOrder = (req.user && req.user.role === 'reseller') || (moderator && moderator.role === 'reseller');

    // Fetch system settings
    let settings = await SystemSettings.findOne();
    if (!settings) {
      settings = {
        deliverySettings: { type: 'Fixed', fixedCharge: 80, freeDeliveryEnabled: false },
        codSettings: { enabled: true, chargeType: 'Percentage', value: 1 },
        referralSettings: { enabled: true, discountType: 'Percentage', value: 5 }
      };
    }

    // Validate stock and fetch buying/landed cost
    let calculatedOrderItems = [];
    let subtotal = 0;
    let landedCostTotal = 0;

    for (const item of orderItems) {
      const product = await Product.findById(item.product).populate('bundleItems.product');
      if (!product) {
        return res.status(404).json({ message: `Product ${item.name} not found` });
      }

      let costPrice = 0;
      let sellPrice = item.price;

      if (product.isBundle) {
        let bundleCostPrice = 0;
        for (const bundleItem of product.bundleItems) {
          const compProduct = bundleItem.product;
          if (!compProduct) {
            return res.status(404).json({ message: `Component product not found in bundle ${product.name}` });
          }
          const requiredQty = (bundleItem.qty || 1) * item.qty;
          let compCost = 0;
          if (bundleItem.variant) {
            const variant = compProduct.variants && compProduct.variants.find(v => v.name === bundleItem.variant);
            if (!variant) {
              return res.status(400).json({ message: `Variant ${bundleItem.variant} of component ${compProduct.name} not found for bundle ${product.name}` });
            }
            if (variant.stock < requiredQty) {
              return res.status(400).json({ message: `Component ${compProduct.name} (${variant.name}) is out of stock` });
            }
            compCost = variant.landedCost || variant.buyingPrice || 0;
            variant.stock -= requiredQty;
          } else {
            if (compProduct.stock < requiredQty) {
              return res.status(400).json({ message: `Component ${compProduct.name} is out of stock` });
            }
            compCost = compProduct.landedCost || compProduct.buyingPrice || 0;
            compProduct.stock -= requiredQty;
          }
          compProduct.markModified('variants');
          await compProduct.save();
          bundleCostPrice += compCost * (bundleItem.qty || 1);
        }
        costPrice = bundleCostPrice;
      } else if (item.variant) {
        const variant = product.variants.find(v => v.name === item.variant);
        if (!variant) {
          return res.status(400).json({ message: `Variant ${item.variant} not found for ${product.name}` });
        }
        if (variant.stock < item.qty) {
          return res.status(400).json({ message: `${product.name} (${variant.name}) is out of stock` });
        }
        
        costPrice = variant.landedCost || variant.buyingPrice || 0;
        variant.stock -= item.qty;
        product.markModified('variants');
        await product.save();
      } else {
        if (product.stock < item.qty) {
          return res.status(400).json({ message: `${product.name} is out of stock` });
        }
        
        costPrice = product.landedCost || product.buyingPrice || 0;
        product.stock -= item.qty;
        await product.save();
      }

      subtotal += roundMoney(sellPrice * item.qty);
      landedCostTotal += roundMoney(costPrice * item.qty);

      let modPrice = 0;
      if (item.variant) {
        const variant = product.variants.find(v => v.name === item.variant);
        if (variant) {
          modPrice = isResellerOrder ? (variant.resellerPrice ?? variant.moderatorPrice ?? 0) : (variant.moderatorPrice || 0);
        }
      } else {
        modPrice = isResellerOrder ? (product.resellerPrice ?? product.moderatorPrice ?? 0) : (product.moderatorPrice || 0);
      }

      calculatedOrderItems.push({
        product: item.product,
        name: product.name,
        image: item.image || (product.images && product.images[0]) || '',
        price: isGift ? 0 : roundMoney(sellPrice),
        buyingCost: roundMoney(costPrice),
        qty: item.qty,
        variant: item.variant || '',
        moderatorPrice: roundMoney(modPrice),
        sellingPrice: roundMoney(sellPrice),
        profitMargin: roundMoney(sellPrice - modPrice)
      });
    }

    // Calculate Discounts (Only one of referralCode or couponCode can be applied)
    let couponDiscount = 0;
    let couponId = null;
    let referralDiscount = 0;
    let refUsedCode = '';
    let referralCommission = 0;
    let referralOwnerId = null;

    if (req.user && req.user.role === 'reseller' && !isGift) {
      referralOwnerId = req.user._id;
      refUsedCode = req.user.referralCode || '';
      referralCommission = calculatedOrderItems.reduce((sum, item) => sum + (item.profitMargin * item.qty), 0);
    } else if (moderator && !isGift) {
      refUsedCode = moderator.referralCode;
      referralOwnerId = moderator._id;
      
      const refConfig = settings.referralSettings;
      if (refConfig && refConfig.enabled && subtotal >= refConfig.minOrder) {
        if (refConfig.discountType === 'Percentage') {
          referralDiscount = roundMoney((refConfig.value / 100) * subtotal);
          if (refConfig.maxDiscount !== null && referralDiscount > refConfig.maxDiscount) {
            referralDiscount = refConfig.maxDiscount;
          }
        } else {
          referralDiscount = refConfig.value;
        }
      }

      if (moderator.role === 'reseller') {
        referralCommission = calculatedOrderItems.reduce((sum, item) => sum + (item.profitMargin * item.qty), 0);
      } else {
        if (refConfig && refConfig.enabled && subtotal >= refConfig.minOrder) {
          if (refConfig.commissionType === 'Percentage') {
            referralCommission = Math.round((refConfig.commissionValue / 100) * (subtotal - referralDiscount));
          } else {
            referralCommission = refConfig.commissionValue || 50;
          }
        }
      }
    } else if (couponCode && !isGift) {
      const coupon = await Coupon.findOne({ code: couponCode.toUpperCase(), status: 'Active' });
      if (coupon) {
        const isNotExpired = !coupon.expiryDate || new Date() < coupon.expiryDate;
        const isUnderLimit = coupon.usageLimit === null || coupon.usedCount < coupon.usageLimit;
        const isAboveMin = subtotal >= coupon.minOrder;

        if (isNotExpired && isUnderLimit && isAboveMin) {
          couponId = coupon._id;
          if (coupon.discountType === 'Percentage') {
            couponDiscount = roundMoney((coupon.value / 100) * subtotal);
            if (coupon.maxDiscount !== null && couponDiscount > coupon.maxDiscount) {
              couponDiscount = coupon.maxDiscount;
            }
          } else {
            couponDiscount = coupon.value;
          }
          coupon.usedCount += 1;
          await coupon.save();
        }
      }
    }

    // Calculate Delivery Charge
    let deliveryCharge = 0;
    const delConfig = settings.deliverySettings;
    if (!isGift) {
      let isFreeDelivery = false;
      if (delConfig && delConfig.freeDeliveryEnabled && subtotal >= delConfig.freeDeliveryMinAmount) {
        isFreeDelivery = true;
      }

      if (!isFreeDelivery) {
        if (delConfig.type === 'District' && shippingAddress.district) {
          const match = delConfig.districtCharges.find(
            d => d.district.toLowerCase() === shippingAddress.district.toLowerCase()
          );
          deliveryCharge = match ? match.charge : delConfig.fixedCharge;
        } else if (delConfig.type === 'Courier' && shippingAddress.courier) {
          const match = delConfig.courierCharges.find(
            c => c.courier.toLowerCase() === shippingAddress.courier.toLowerCase()
          );
          deliveryCharge = match ? match.charge : delConfig.fixedCharge;
        } else {
          deliveryCharge = delConfig.fixedCharge || 80;
        }
      }
    }

    // Calculate COD Charge
    let codCharge = 0;
    const codConfig = settings.codSettings;
    if (paymentMethod === 'Cash On Delivery' && codConfig && codConfig.enabled && !isGift) {
      const activeSubtotal = subtotal - couponDiscount - referralDiscount;
      if (codConfig.chargeType === 'Percentage') {
        codCharge = Math.round((codConfig.value / 100) * activeSubtotal);
      } else {
        codCharge = codConfig.value;
      }
    }

    subtotal = roundMoney(subtotal);
    landedCostTotal = roundMoney(landedCostTotal);
    couponDiscount = roundMoney(couponDiscount);
    referralDiscount = roundMoney(referralDiscount);
    referralCommission = roundMoney(referralCommission);
    deliveryCharge = roundMoney(deliveryCharge);
    codCharge = roundMoney(codCharge);

    const finalSubtotal = isGift ? 0 : roundMoney(subtotal - couponDiscount - referralDiscount);
    const totalPrice = roundMoney(finalSubtotal + deliveryCharge + codCharge);

    // Affiliate tracking integration
    let isAffiliateOrder = false;
    let affiliateUser = null;
    let affiliateCommission = 0;

    const affiliateId = req.body.affiliateId;
    console.log(`[Affiliate Debug] Guest checkout: req.body.affiliateId = ${affiliateId}, guest user ID = ${user?._id}`);

    if (affiliateId) {
      if (user && user._id.toString() === affiliateId) {
        console.log(`[Affiliate Debug] Guest checkout self-referral blocked. Guest matches affiliate.`);
      } else {
        const affiliate = await User.findById(affiliateId);
        if (!affiliate) {
          console.log(`[Affiliate Debug] Guest checkout affiliate user not found: ${affiliateId}`);
        } else if (affiliate.affiliateStatus !== 'approved') {
          console.log(`[Affiliate Debug] Guest checkout affiliate account status is not approved: ${affiliate.affiliateStatus}`);
        } else {
          isAffiliateOrder = true;
          affiliateUser = affiliateId;
          console.log(`[Affiliate Debug] Guest checkout affiliate verified successfully: ${affiliate.name}`);

          // Calculate commissions for each item in the order
          let totalAffCommission = 0;
          for (const item of calculatedOrderItems) {
            const productObj = await Product.findById(item.product);
            if (productObj) {
            let itemComm = 0;
            const commType = productObj.affiliateCommissionType || 'Default';
            const commVal = productObj.affiliateCommissionValue || 0;

            if (commType === 'Percentage') {
              itemComm = (commVal / 100) * (item.price * item.qty);
            } else if (commType === 'Fixed') {
              itemComm = commVal * item.qty;
            } else {
              // Fallback to global settings
              const globalType = settings.affiliateSettings?.commissionType || 'Percentage';
              const globalValue = settings.affiliateSettings?.value || 10;
              if (globalType === 'Percentage') {
                itemComm = (globalValue / 100) * (item.price * item.qty);
              } else {
                itemComm = globalValue * item.qty;
              }
            }
            totalAffCommission += itemComm;
          }
        }
        affiliateCommission = roundMoney(totalAffCommission);
      }
    }
  }

    const order = new Order({
      user: user._id,
      orderItems: calculatedOrderItems,
      shippingAddress,
      paymentMethod,
      paymentDetails: {
        senderMobile: paymentDetails?.senderMobile || '',
        transactionId: paymentDetails?.transactionId || '',
        screenshot: paymentDetails?.screenshot || ''
      },
      paymentStatus: 'Unpaid',
      totalPrice,
      deliveryCharge,
      codCharge,
      discount: couponDiscount + referralDiscount,
      couponApplied: couponId,
      couponDiscount,
      referralUsed: refUsedCode,
      referralDiscount,
      referralCommission,
      referralCommissionStatus: 'Pending',
      referralOwner: referralOwnerId,
      landedCostTotal,
      isGift: !!isGift,
      giftDetails: isGift ? {
        receiverName: giftDetails?.receiverName || shippingAddress.fullName,
        phone: giftDetails?.phone || shippingAddress.phone,
        address: giftDetails?.address || shippingAddress.address,
        reason: giftDetails?.reason || '',
        packagingCost: roundMoney(giftDetails?.packagingCost || 0),
        otherExpense: roundMoney(giftDetails?.otherExpense || 0)
      } : undefined,
      status: 'Pending',
      isDelivered: false,
      createdBy: user._id,
      salesChannel: 'Online',
      isAffiliateOrder,
      affiliateUser,
      affiliateCommission,
      affiliateCommissionStatus: 'Pending'
    });

    const createdOrder = await order.save();

    // Mark tracking click converted
    if (isAffiliateOrder) {
      try {
        const AffiliateClick = require('../models/AffiliateClick');
        const productIds = calculatedOrderItems.map(item => item.product);
        await AffiliateClick.findOneAndUpdate(
          {
            affiliate: affiliateId,
            product: { $in: productIds },
            isConverted: false
          },
          {
            isConverted: true,
            order: createdOrder._id
          },
          { sort: { createdAt: -1 } }
        );
      } catch (clickErr) {
        console.error('Failed to link converted affiliate click', clickErr);
      }
    }

    // Analytics Tracking Integration
    try {
      const CartLog = require('../models/CartLog');
      const ActionLog = require('../models/ActionLog');

      await CartLog.findOneAndUpdate(
        { sessionToken: req.body.sessionToken || 'N/A' },
        { isAbandoned: false }
      );

      for (const item of createdOrder.orderItems) {
        await ActionLog.create({
          type: 'order_place',
          product: item.product,
          user: user._id,
          sessionToken: req.body.sessionToken || 'direct_order_session'
        });
      }
    } catch (err) {
      console.error('Failed to update analytics logs on guest order creation:', err);
    }

    // Send email alert to admin asynchronously
    sendNewOrderAlert(createdOrder);

    res.status(201).json(createdOrder);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// CREATE ORDER (Online or POS/Offline)
// ===================================
router.post('/', protect, async (req, res) => {
  try {
    const {
      orderItems,
      shippingAddress,
      paymentMethod,
      paymentDetails,
      couponCode,
      referralCode,
      isGift,
      giftDetails,
      isOffline,
      salesChannel
    } = req.body;

    if (!orderItems || orderItems.length === 0) {
      return res.status(400).json({ message: 'No order items' });
    }

    // Lookup moderator/reseller first
    let moderator = null;
    if (referralCode) {
      moderator = await User.findOne({
        referralCode: referralCode.toUpperCase(),
        role: { $in: ['admin', 'moderator', 'reseller'] }
      });
    }
    const isResellerOrder = (req.user && req.user.role === 'reseller') || (moderator && moderator.role === 'reseller');

    // Fetch system settings
    let settings = await SystemSettings.findOne();
    if (!settings) {
      settings = {
        deliverySettings: { type: 'Fixed', fixedCharge: 80, freeDeliveryEnabled: false },
        codSettings: { enabled: true, chargeType: 'Percentage', value: 1 },
        referralSettings: { enabled: true, discountType: 'Percentage', value: 5 }
      };
    }

    // Validate stock and fetch buying/landed cost
    let calculatedOrderItems = [];
    let subtotal = 0;
    let landedCostTotal = 0;

    for (const item of orderItems) {
      if (item.isUnlisted) {
        const itemQty = Number(item.qty || 1);
        const itemPrice = Number(item.price || 0);
        const itemBuyingCost = Number(item.buyingCost || 0);

        subtotal += roundMoney(itemPrice * itemQty);
        landedCostTotal += roundMoney(itemBuyingCost * itemQty);

        calculatedOrderItems.push({
          product: null,
          name: item.name,
          image: item.image || 'https://placehold.co/600x600?text=Unlisted+Product',
          price: roundMoney(itemPrice),
          buyingCost: roundMoney(itemBuyingCost),
          qty: itemQty,
          variant: '',
          moderatorPrice: roundMoney(itemPrice),
          sellingPrice: roundMoney(itemPrice),
          profitMargin: roundMoney(itemPrice - itemBuyingCost),
          isUnlisted: true
        });
        continue;
      }

      const product = await Product.findById(item.product).populate('bundleItems.product');
      if (!product) {
        return res.status(404).json({ message: `Product ${item.name} not found` });
      }

      let costPrice = 0;
      let sellPrice = item.price; // default to passed price

      // Price constraints validation for moderators & resellers
      const isModOrReseller = req.user.role === 'moderator' || req.user.role === 'reseller';
      if (isModOrReseller && !isGift) {
        let minPrice = 0;
        let maxPrice = 0;

        if (item.variant) {
          const variant = product.variants.find(v => v.name === item.variant);
          if (!variant) {
            return res.status(400).json({ message: `Variant ${item.variant} not found for ${product.name}` });
          }
          minPrice = req.user.role === 'reseller' 
            ? (variant.resellerPrice ?? variant.moderatorPrice ?? 0) 
            : (variant.moderatorPrice || 0);
          maxPrice = variant.salePrice || variant.price || 0;
        } else {
          minPrice = req.user.role === 'reseller' 
            ? (product.resellerPrice ?? product.moderatorPrice ?? 0) 
            : (product.moderatorPrice || 0);
          maxPrice = product.salePrice || product.price || 0;
        }

        if (sellPrice < minPrice) {
          return res.status(400).json({ message: `Selling Price cannot be lower than the Reseller Price (৳${minPrice}).` });
        }
        if (sellPrice > maxPrice) {
          return res.status(400).json({ message: `Selling Price cannot exceed the Customer Sale Price (৳${maxPrice}).` });
        }
      }

      if (product.isBundle) {
        let bundleCostPrice = 0;
        for (const bundleItem of product.bundleItems) {
          const compProduct = bundleItem.product;
          if (!compProduct) {
            return res.status(404).json({ message: `Component product not found in bundle ${product.name}` });
          }
          const requiredQty = (bundleItem.qty || 1) * item.qty;
          let compCost = 0;
          if (bundleItem.variant) {
            const variant = compProduct.variants && compProduct.variants.find(v => v.name === bundleItem.variant);
            if (!variant) {
              return res.status(400).json({ message: `Variant ${bundleItem.variant} of component ${compProduct.name} not found for bundle ${product.name}` });
            }
            if (variant.stock < requiredQty) {
              return res.status(400).json({ message: `Component ${compProduct.name} (${variant.name}) is out of stock` });
            }
            compCost = variant.landedCost || variant.buyingPrice || 0;
            variant.stock -= requiredQty;
          } else {
            if (compProduct.stock < requiredQty) {
              return res.status(400).json({ message: `Component ${compProduct.name} is out of stock` });
            }
            compCost = compProduct.landedCost || compProduct.buyingPrice || 0;
            compProduct.stock -= requiredQty;
          }
          compProduct.markModified('variants');
          await compProduct.save();
          bundleCostPrice += compCost * (bundleItem.qty || 1);
        }
        costPrice = bundleCostPrice;
      } else if (item.variant) {
        const variant = product.variants.find(v => v.name === item.variant);
        if (!variant) {
          return res.status(400).json({ message: `Variant ${item.variant} not found for ${product.name}` });
        }
        if (variant.stock < item.qty) {
          return res.status(400).json({ message: `${product.name} (${variant.name}) is out of stock` });
        }
        
        costPrice = variant.landedCost || variant.buyingPrice || 0;
        variant.stock -= item.qty;
        product.markModified('variants');
        await product.save();
      } else {
        if (product.stock < item.qty) {
          return res.status(400).json({ message: `${product.name} is out of stock` });
        }
        
        costPrice = product.landedCost || product.buyingPrice || 0;
        product.stock -= item.qty;
        await product.save();
      }

      subtotal += roundMoney(sellPrice * item.qty);
      landedCostTotal += roundMoney(costPrice * item.qty);

      let modPrice = 0;
      if (item.variant) {
        const variant = product.variants.find(v => v.name === item.variant);
        if (variant) {
          modPrice = isResellerOrder ? (variant.resellerPrice ?? variant.moderatorPrice ?? 0) : (variant.moderatorPrice || 0);
        }
      } else {
        modPrice = isResellerOrder ? (product.resellerPrice ?? product.moderatorPrice ?? 0) : (product.moderatorPrice || 0);
      }

      calculatedOrderItems.push({
        product: item.product,
        name: product.name,
        image: item.image || (product.images && product.images[0]) || '',
        price: isGift ? 0 : roundMoney(sellPrice),
        buyingCost: roundMoney(costPrice),
        qty: item.qty,
        variant: item.variant || '',
        moderatorPrice: roundMoney(modPrice),
        sellingPrice: roundMoney(sellPrice),
        profitMargin: roundMoney(sellPrice - modPrice)
      });
    }

    // Calculate Discounts (Only one of referralCode or couponCode can be applied)
    let couponDiscount = 0;
    let couponId = null;
    let referralDiscount = 0;
    let refUsedCode = '';
    let referralCommission = 0;
    let referralOwnerId = null;

    if (req.user && req.user.role === 'reseller' && !isGift) {
      referralOwnerId = req.user._id;
      refUsedCode = req.user.referralCode || '';
      referralCommission = calculatedOrderItems.reduce((sum, item) => sum + (item.profitMargin * item.qty), 0);
    } else if (moderator && !isGift) {
      refUsedCode = moderator.referralCode;
      referralOwnerId = moderator._id;
      
      const refConfig = settings.referralSettings;
      if (refConfig && refConfig.enabled && subtotal >= refConfig.minOrder) {
        if (refConfig.discountType === 'Percentage') {
          referralDiscount = roundMoney((refConfig.value / 100) * subtotal);
          if (refConfig.maxDiscount !== null && referralDiscount > refConfig.maxDiscount) {
            referralDiscount = refConfig.maxDiscount;
          }
        } else {
          referralDiscount = refConfig.value;
        }
      }

      if (moderator.role === 'reseller') {
        referralCommission = calculatedOrderItems.reduce((sum, item) => sum + (item.profitMargin * item.qty), 0);
      } else {
        if (refConfig && refConfig.enabled && subtotal >= refConfig.minOrder) {
          if (refConfig.commissionType === 'Percentage') {
            referralCommission = Math.round((refConfig.commissionValue / 100) * (subtotal - referralDiscount));
          } else {
            referralCommission = refConfig.commissionValue || 50;
          }
        }
      }
    } else if (couponCode && !isGift) {
      const coupon = await Coupon.findOne({ code: couponCode.toUpperCase(), status: 'Active' });
      if (coupon) {
        const isNotExpired = !coupon.expiryDate || new Date() < coupon.expiryDate;
        const isUnderLimit = coupon.usageLimit === null || coupon.usedCount < coupon.usageLimit;
        const isAboveMin = subtotal >= coupon.minOrder;

        if (isNotExpired && isUnderLimit && isAboveMin) {
          couponId = coupon._id;
          if (coupon.discountType === 'Percentage') {
            couponDiscount = roundMoney((coupon.value / 100) * subtotal);
            if (coupon.maxDiscount !== null && couponDiscount > coupon.maxDiscount) {
              couponDiscount = coupon.maxDiscount;
            }
          } else {
            couponDiscount = coupon.value;
          }
          coupon.usedCount += 1;
          await coupon.save();
        }
      }
    }

    // Calculate Delivery Charge
    let deliveryCharge = 0;
    if (isOffline) {
      deliveryCharge = req.body.deliveryCharge !== undefined ? (Number(req.body.deliveryCharge) || 0) : 0;
    } else if (!isGift) {
      const delConfig = settings.deliverySettings;
      // Check if Free Delivery Rule applies
      let isFreeDelivery = false;
      if (delConfig && delConfig.freeDeliveryEnabled && subtotal >= delConfig.freeDeliveryMinAmount) {
        isFreeDelivery = true;
      }

      if (!isFreeDelivery) {
        if (delConfig.type === 'District' && shippingAddress.district) {
          const match = delConfig.districtCharges.find(
            d => d.district.toLowerCase() === shippingAddress.district.toLowerCase()
          );
          deliveryCharge = match ? match.charge : delConfig.fixedCharge;
        } else if (delConfig.type === 'Courier' && shippingAddress.courier) {
          const match = delConfig.courierCharges.find(
            c => c.courier.toLowerCase() === shippingAddress.courier.toLowerCase()
          );
          deliveryCharge = match ? match.charge : delConfig.fixedCharge;
        } else {
          deliveryCharge = delConfig.fixedCharge || 80;
        }
      }
    } else {
      // For Gifts, delivery cost is saved in giftDetails
      deliveryCharge = 0;
    }

    // Calculate COD Charge
    let codCharge = 0;
    const codConfig = settings.codSettings;
    if (paymentMethod === 'Cash On Delivery' && codConfig && codConfig.enabled && !isGift) {
      const activeSubtotal = subtotal - couponDiscount - referralDiscount;
      if (codConfig.chargeType === 'Percentage') {
        codCharge = Math.round((codConfig.value / 100) * activeSubtotal);
      } else {
        codCharge = codConfig.value;
      }
    }

    let finalDiscount = couponDiscount + referralDiscount;
    if (isOffline && req.body.discount !== undefined) {
      finalDiscount = Number(req.body.discount) || 0;
    }

    subtotal = roundMoney(subtotal);
    landedCostTotal = roundMoney(landedCostTotal);
    couponDiscount = roundMoney(couponDiscount);
    referralDiscount = roundMoney(referralDiscount);
    referralCommission = roundMoney(referralCommission);
    deliveryCharge = roundMoney(deliveryCharge);
    codCharge = roundMoney(codCharge);

    // Final Grand Total
    const finalSubtotal = isGift ? 0 : roundMoney(subtotal - finalDiscount);
    const totalPrice = roundMoney(finalSubtotal + deliveryCharge + codCharge);

    let isModeratorOrder = req.body.isModeratorOrder !== undefined ? req.body.isModeratorOrder : (req.user.role === 'moderator');
    let moderatorUserObj = isModeratorOrder ? req.user.id : null;

    if (req.user && req.user.role === 'admin' && req.body.moderatorUser) {
      isModeratorOrder = true;
      moderatorUserObj = req.body.moderatorUser;
    }

    const moderatorProfitTotal = isModeratorOrder
      ? roundMoney(calculatedOrderItems.reduce((sum, item) => sum + (item.profitMargin * item.qty), 0))
      : 0;

    // Generate shortId sequentially (starting from 0001)
    const lastOrder = await Order.findOne({ shortId: { $ne: '' } }).sort({ shortId: -1 });
    let nextNum = 1;
    if (lastOrder && lastOrder.shortId) {
      const lastNum = parseInt(lastOrder.shortId, 10);
      if (!isNaN(lastNum)) {
        nextNum = lastNum + 1;
      }
    }
    const shortId = String(nextNum).padStart(4, '0');

    // Affiliate tracking integration
    let isAffiliateOrder = false;
    let affiliateUser = null;
    let affiliateCommission = 0;

    const affiliateId = req.body.affiliateId;
    console.log(`[Affiliate Debug] Regular checkout: req.body.affiliateId = ${affiliateId}, req.user.id = ${req.user?.id}`);
    
    if (affiliateId) {
      if (req.user && req.user.id === affiliateId) {
        console.log(`[Affiliate Debug] Self-referral detected and blocked. User cannot refer themselves.`);
      } else {
        const affiliate = await User.findById(affiliateId);
        if (!affiliate) {
          console.log(`[Affiliate Debug] Affiliate user not found for ID: ${affiliateId}`);
        } else if (affiliate.affiliateStatus !== 'approved') {
          console.log(`[Affiliate Debug] Affiliate account status is not approved: ${affiliate.affiliateStatus}`);
        } else {
          isAffiliateOrder = true;
          affiliateUser = affiliateId;
          console.log(`[Affiliate Debug] Affiliate order verified successfully for affiliate: ${affiliate.name}`);

          // Calculate commissions for each item in the order
          let totalAffCommission = 0;
          for (const item of calculatedOrderItems) {
            const productObj = await Product.findById(item.product);
            if (productObj) {
            let itemComm = 0;
            const commType = productObj.affiliateCommissionType || 'Default';
            const commVal = productObj.affiliateCommissionValue || 0;

            if (commType === 'Percentage') {
              itemComm = (commVal / 100) * (item.price * item.qty);
            } else if (commType === 'Fixed') {
              itemComm = commVal * item.qty;
            } else {
              // Fallback to global settings
              const globalType = settings.affiliateSettings?.commissionType || 'Percentage';
              const globalValue = settings.affiliateSettings?.value || 10;
              if (globalType === 'Percentage') {
                itemComm = (globalValue / 100) * (item.price * item.qty);
              } else {
                itemComm = globalValue * item.qty;
              }
            }
            totalAffCommission += itemComm;
          }
        }
        affiliateCommission = roundMoney(totalAffCommission);
      }
    }
  }

    let orderAmountPaid = 0;
    let orderDueAmount = 0;
    let orderDueStatus = 'Paid';
    let orderPaymentStatus = 'Unpaid';

    if (isOffline) {
      if (req.body.amountPaid !== undefined) {
        orderAmountPaid = Number(req.body.amountPaid) || 0;
        orderDueAmount = Math.max(0, totalPrice - orderAmountPaid);
        orderDueStatus = orderDueAmount > 0 ? 'Due' : 'Paid';
        orderPaymentStatus = orderDueAmount > 0 ? 'Unpaid' : 'Paid';
      } else {
        orderAmountPaid = totalPrice;
        orderDueAmount = 0;
        orderDueStatus = 'Paid';
        orderPaymentStatus = 'Paid';
      }
    } else {
      orderAmountPaid = 0;
      orderDueAmount = 0;
      orderDueStatus = 'Paid';
      orderPaymentStatus = 'Unpaid';
    }

    const order = new Order({
      shortId,
      user: req.user.id,
      orderItems: calculatedOrderItems,
      shippingAddress,
      paymentMethod,
      paymentDetails: {
        senderMobile: paymentDetails?.senderMobile || '',
        transactionId: paymentDetails?.transactionId || '',
        screenshot: paymentDetails?.screenshot || ''
      },
      paymentStatus: orderPaymentStatus,
      amountPaid: orderAmountPaid,
      dueAmount: orderDueAmount,
      dueStatus: orderDueStatus,
      totalPrice,
      deliveryCharge,
      codCharge,
      discount: finalDiscount,
      couponApplied: couponId,
      couponDiscount,
      referralUsed: refUsedCode,
      referralDiscount,
      referralCommission,
      referralCommissionStatus: 'Pending',
      referralOwner: referralOwnerId,
      landedCostTotal,
      isGift: !!isGift,
      giftDetails: isGift ? {
        receiverName: giftDetails?.receiverName || shippingAddress.fullName,
        phone: giftDetails?.phone || shippingAddress.phone,
        address: giftDetails?.address || shippingAddress.address,
        reason: giftDetails?.reason || '',
        packagingCost: roundMoney(giftDetails?.packagingCost || 0),
        otherExpense: roundMoney(giftDetails?.otherExpense || 0)
      } : undefined,
      status: isOffline ? 'Delivered' : 'Pending',
      isDelivered: !!isOffline,
      deliveredAt: isOffline ? (req.body.date ? new Date(req.body.date) : Date.now()) : null,
      createdAt: req.body.date ? new Date(req.body.date) : undefined,
      receivedBy: isOffline ? (moderatorUserObj || req.user.id) : null,
      createdBy: req.user.id,
      salesChannel: isOffline ? (salesChannel || 'Offline') : 'Online',
      isModeratorOrder,
      moderatorUser: moderatorUserObj,
      moderatorProfitTotal,
      isAffiliateOrder,
      affiliateUser,
      affiliateCommission,
      affiliateCommissionStatus: 'Pending'
    });

    const createdOrder = await order.save();

    // Mark tracking click converted
    if (isAffiliateOrder) {
      try {
        const AffiliateClick = require('../models/AffiliateClick');
        const productIds = calculatedOrderItems.map(item => item.product);
        await AffiliateClick.findOneAndUpdate(
          {
            affiliate: affiliateId,
            product: { $in: productIds },
            isConverted: false
          },
          {
            isConverted: true,
            order: createdOrder._id
          },
          { sort: { createdAt: -1 } }
        );
      } catch (clickErr) {
        console.error('Failed to link converted affiliate click', clickErr);
      }
    }

    // Analytics Tracking Integration
    try {
      const CartLog = require('../models/CartLog');
      const ActionLog = require('../models/ActionLog');

      await CartLog.findOneAndUpdate(
        { $or: [{ user: req.user.id }, { sessionToken: req.body.sessionToken || 'N/A' }] },
        { isAbandoned: false }
      );

      for (const item of createdOrder.orderItems) {
        await ActionLog.create({
          type: 'order_place',
          product: item.product,
          user: req.user.id,
          sessionToken: req.body.sessionToken || 'direct_order_session'
        });
      }
    } catch (err) {
      console.error('Failed to update analytics logs on order creation:', err);
    }

    // Trigger commission for auto-delivered POS / Offline orders
    if (createdOrder.status === 'Delivered' && createdOrder.referralOwner && createdOrder.referralCommission > 0) {
      const owner = await User.findById(createdOrder.referralOwner);
      if (owner) {
        if (!owner.wallet) {
          owner.wallet = { availableBalance: 0, pendingCommission: 0, paidCommission: 0, totalReferralOrders: 0, totalSalesGenerated: 0, totalDiscountGiven: 0 };
        }
        owner.wallet.availableBalance += createdOrder.referralCommission;
        owner.wallet.totalReferralOrders += 1;
        owner.wallet.totalSalesGenerated += (createdOrder.totalPrice - createdOrder.deliveryCharge - createdOrder.codCharge);
        owner.wallet.totalDiscountGiven += createdOrder.referralDiscount;
        
        createdOrder.referralCommissionStatus = 'Earned';
        await createdOrder.save();

        await WalletTransaction.create({
          user: owner._id,
          type: 'Commission',
          amount: createdOrder.referralCommission,
          balanceAfter: owner.wallet.availableBalance,
          status: 'Completed',
          note: `Commission earned for POS Order #${createdOrder._id}`,
          order: createdOrder._id
        });
        await owner.save();
      }
    }

    // Send email alert to admin asynchronously
    sendNewOrderAlert(createdOrder);

    res.status(201).json(createdOrder);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// GET MY ORDERS (For Customer)
// ===================================
router.get('/my-orders', protect, async (req, res) => {
  try {
    const orders = await Order.find({ user: req.user.id }).populate('orderItems.product').sort({ createdAt: -1 });
    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// GET MODERATOR PLACED SALES (Moderator/Admin Only)
// ===================================
router.get('/moderator-sales', protect, adminOrModerator, async (req, res) => {
  try {
    const orders = await Order.find({ moderatorUser: req.user.id }).sort({ createdAt: -1 });
    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// GET ALL ORDERS (Admin & Moderator Scoped)
// ===================================
router.get('/', protect, adminOrModerator, async (req, res) => {
  try {
    let query = {};
    if (req.user.role !== 'admin') {
      // Moderator sees claimed orders OR unclaimed Pending orders
      query = {
        $or: [
          { receivedBy: req.user.id },
          { receivedBy: { $exists: false }, status: 'Pending' },
          { receivedBy: null, status: 'Pending' }
        ]
      };
    }
    const orders = await Order.find(query)
      .populate('user', 'name phone')
      .populate('receivedBy', 'name')
      .populate('moderatorUser', 'name')
      .sort({ createdAt: -1 });

    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// CLAIM ORDER (Moderator)
// ===================================
router.put('/:id/claim', protect, adminOrModerator, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });
    if (order.receivedBy) {
      return res.status(400).json({ message: 'Order already claimed by another user' });
    }

    order.receivedBy = req.user.id;
    order.status = 'Confirmed'; // Move to Confipped/Confirmed status
    await order.save();

    res.json({ message: 'Order claimed successfully', order });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// UPDATE ORDER STATUS (7-Status Machine)
// ===================================
router.put('/:id/status', protect, adminOrModerator, async (req, res) => {
  try {
    const { status, paymentStatus } = req.body;
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });

    const oldStatus = order.status;

    // Handle stock changes
    await handleStockForStatusChange(order, oldStatus, status);

    order.status = status;
    if (status === 'Delivered') {
      order.isDelivered = true;
      order.deliveredAt = Date.now();
      order.paymentStatus = 'Paid';
    } else if (status === 'Cancelled' || status === 'Returned' || status === 'Refunded') {
      order.isDelivered = false;
      order.deliveredAt = null;
    }

    if (paymentStatus) {
      order.paymentStatus = paymentStatus;
    }

    // Referral Commission status logic
    if (order.referralOwner && order.referralCommission > 0) {
      const owner = await User.findById(order.referralOwner);
      if (owner) {
        if (!owner.wallet) {
          owner.wallet = { availableBalance: 0, pendingCommission: 0, paidCommission: 0, totalReferralOrders: 0, totalSalesGenerated: 0, totalDiscountGiven: 0 };
        }
        
        // Ensure values are numbers to prevent NaN
        owner.wallet.availableBalance = Number(owner.wallet.availableBalance || 0);
        owner.wallet.totalReferralOrders = Number(owner.wallet.totalReferralOrders || 0);
        owner.wallet.totalSalesGenerated = Number(owner.wallet.totalSalesGenerated || 0);
        owner.wallet.totalDiscountGiven = Number(owner.wallet.totalDiscountGiven || 0);

        // Transition 1: From Pending to Delivered (Credit Wallet Available Balance)
        if (status === 'Delivered' && order.referralCommissionStatus === 'Pending') {
          owner.wallet.availableBalance += order.referralCommission;
          owner.wallet.totalReferralOrders += 1;
          owner.wallet.totalSalesGenerated += (order.totalPrice - order.deliveryCharge - order.codCharge);
          owner.wallet.totalDiscountGiven += order.referralDiscount;
          
          order.referralCommissionStatus = 'Earned';

          await WalletTransaction.create({
            user: owner._id,
            type: 'Commission',
            amount: order.referralCommission,
            balanceAfter: owner.wallet.availableBalance,
            status: 'Completed',
            note: `Commission earned for Order #${order._id}`,
            order: order._id
          });
          
          owner.markModified('wallet');
          await owner.save();
        } 
        // Transition 2: From Earned to Cancelled/Returned/Refunded (Revoke Wallet Available Balance)
        else if (['Cancelled', 'Returned', 'Refunded'].includes(status) && order.referralCommissionStatus === 'Earned') {
          owner.wallet.availableBalance -= order.referralCommission;
          if (owner.wallet.availableBalance < 0) owner.wallet.availableBalance = 0;
          owner.wallet.totalReferralOrders = Math.max(0, owner.wallet.totalReferralOrders - 1);
          owner.wallet.totalSalesGenerated = Math.max(0, owner.wallet.totalSalesGenerated - (order.totalPrice - order.deliveryCharge - order.codCharge));
          owner.wallet.totalDiscountGiven = Math.max(0, owner.wallet.totalDiscountGiven - order.referralDiscount);

          order.referralCommissionStatus = 'Cancelled';

          await WalletTransaction.create({
            user: owner._id,
            type: 'Commission',
            amount: -order.referralCommission,
            balanceAfter: owner.wallet.availableBalance,
            status: 'Completed',
            note: `Commission revoked (Order status changed to ${status})`,
            order: order._id
          });

          owner.markModified('wallet');
          await owner.save();
        }
        // Transition 3: From Pending to Cancelled/Returned/Refunded (Cancel pending commission)
        else if (['Cancelled', 'Returned', 'Refunded'].includes(status) && order.referralCommissionStatus === 'Pending') {
          order.referralCommissionStatus = 'Cancelled';
        }
        // Transition 4: From Cancelled/Returned/Refunded back to Delivered (Re-credit Wallet Available Balance)
        else if (status === 'Delivered' && order.referralCommissionStatus === 'Cancelled') {
          owner.wallet.availableBalance += order.referralCommission;
          owner.wallet.totalReferralOrders += 1;
          owner.wallet.totalSalesGenerated += (order.totalPrice - order.deliveryCharge - order.codCharge);
          owner.wallet.totalDiscountGiven += order.referralDiscount;
          
          order.referralCommissionStatus = 'Earned';

          await WalletTransaction.create({
            user: owner._id,
            type: 'Commission',
            amount: order.referralCommission,
            balanceAfter: owner.wallet.availableBalance,
            status: 'Completed',
            note: `Commission re-earned for Order #${order._id}`,
            order: order._id
          });
          
          owner.markModified('wallet');
          await owner.save();
        }
      }
    }
    // ===========================================
    // AFFILIATE COMMISSION TRIGGER
    // ===========================================
    if (order.isAffiliateOrder && order.affiliateUser && order.affiliateCommission > 0) {
      const affiliate = await User.findById(order.affiliateUser);
      if (affiliate) {
        if (!affiliate.wallet) {
          affiliate.wallet = { availableBalance: 0, pendingCommission: 0, paidCommission: 0, totalReferralOrders: 0, totalSalesGenerated: 0, totalDiscountGiven: 0 };
        }
        
        affiliate.wallet.availableBalance = Number(affiliate.wallet.availableBalance || 0);

        // Transition 1: From Pending to Delivered (Credit Wallet Available Balance)
        if (status === 'Delivered' && order.affiliateCommissionStatus === 'Pending') {
          affiliate.wallet.availableBalance += order.affiliateCommission;
          order.affiliateCommissionStatus = 'Earned';

          await WalletTransaction.create({
            user: affiliate._id,
            type: 'Commission',
            amount: order.affiliateCommission,
            balanceAfter: affiliate.wallet.availableBalance,
            status: 'Completed',
            note: `Affiliate commission earned for Order #${order._id}`,
            order: order._id
          });
          
          affiliate.markModified('wallet');
          await affiliate.save();
        } 
        // Transition 2: From Earned to Cancelled/Returned/Refunded (Revoke Wallet Available Balance)
        else if (['Cancelled', 'Returned', 'Refunded'].includes(status) && order.affiliateCommissionStatus === 'Earned') {
          affiliate.wallet.availableBalance -= order.affiliateCommission;
          if (affiliate.wallet.availableBalance < 0) affiliate.wallet.availableBalance = 0;
          order.affiliateCommissionStatus = 'Cancelled';

          await WalletTransaction.create({
            user: affiliate._id,
            type: 'Commission',
            amount: -order.affiliateCommission,
            balanceAfter: affiliate.wallet.availableBalance,
            status: 'Completed',
            note: `Affiliate commission revoked (Order status changed to ${status})`,
            order: order._id
          });

          affiliate.markModified('wallet');
          await affiliate.save();
        }
        // Transition 3: From Pending to Cancelled/Returned/Refunded (Cancel pending commission)
        else if (['Cancelled', 'Returned', 'Refunded'].includes(status) && order.affiliateCommissionStatus === 'Pending') {
          order.affiliateCommissionStatus = 'Cancelled';
        }
        // Transition 4: From Cancelled/Returned/Refunded back to Delivered (Re-credit Wallet Available Balance)
        else if (status === 'Delivered' && order.affiliateCommissionStatus === 'Cancelled') {
          affiliate.wallet.availableBalance += order.affiliateCommission;
          order.affiliateCommissionStatus = 'Earned';

          await WalletTransaction.create({
            user: affiliate._id,
            type: 'Commission',
            amount: order.affiliateCommission,
            balanceAfter: affiliate.wallet.availableBalance,
            status: 'Completed',
            note: `Affiliate commission re-earned for Order #${order._id}`,
            order: order._id
          });
          
          affiliate.markModified('wallet');
          await affiliate.save();
        }
      }
    }
    // ===========================================
    // MODERATOR PROFIT COMMISSION TRIGGER
    // ===========================================
    if (order.isModeratorOrder && order.moderatorUser && order.moderatorProfitTotal > 0) {
      const mod = await User.findById(order.moderatorUser);
      if (mod) {
        if (!mod.wallet) {
          mod.wallet = { availableBalance: 0, pendingCommission: 0, paidCommission: 0, totalReferralOrders: 0, totalSalesGenerated: 0, totalDiscountGiven: 0 };
        }

        mod.wallet.availableBalance = Number(mod.wallet.availableBalance || 0);

        // Transition 1: From not Delivered to Delivered (Credit Moderator Available Balance)
        if (status === 'Delivered' && order.moderatorProfitStatus !== 'Earned') {
          mod.wallet.availableBalance += order.moderatorProfitTotal;
          order.moderatorProfitStatus = 'Earned';

          await WalletTransaction.create({
            user: mod._id,
            type: 'Commission',
            amount: order.moderatorProfitTotal,
            balanceAfter: mod.wallet.availableBalance,
            status: 'Completed',
            note: `Moderator profit earned for Order #${order._id}`,
            order: order._id
          });
          
          mod.markModified('wallet');
          await mod.save();
        } 
        // Transition 2: From Earned to Cancelled/Returned/Refunded (Revoke Moderator Available Balance)
        else if (['Cancelled', 'Returned', 'Refunded'].includes(status) && order.moderatorProfitStatus === 'Earned') {
          mod.wallet.availableBalance -= order.moderatorProfitTotal;
          if (mod.wallet.availableBalance < 0) mod.wallet.availableBalance = 0;
          order.moderatorProfitStatus = 'Cancelled';

          await WalletTransaction.create({
            user: mod._id,
            type: 'Commission',
            amount: -order.moderatorProfitTotal,
            balanceAfter: mod.wallet.availableBalance,
            status: 'Completed',
            note: `Moderator profit revoked (Order status changed to ${status})`,
            order: order._id
          });

          mod.markModified('wallet');
          await mod.save();
        }
        // Transition 3: From Pending to Cancelled/Returned/Refunded
        else if (['Cancelled', 'Returned', 'Refunded'].includes(status) && order.moderatorProfitStatus === 'Pending') {
          order.moderatorProfitStatus = 'Cancelled';
        }
        // Transition 4: From Cancelled/Returned/Refunded back to Delivered
        else if (status === 'Delivered' && order.moderatorProfitStatus === 'Cancelled') {
          mod.wallet.availableBalance += order.moderatorProfitTotal;
          order.moderatorProfitStatus = 'Earned';

          await WalletTransaction.create({
            user: mod._id,
            type: 'Commission',
            amount: order.moderatorProfitTotal,
            balanceAfter: mod.wallet.availableBalance,
            status: 'Completed',
            note: `Moderator profit re-earned for Order #${order._id}`,
            order: order._id
          });
          
          mod.markModified('wallet');
          await mod.save();
        }
      }
    }

    await order.save();
    res.json({ message: 'Order status updated successfully', order });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// PAY DUE AMOUNT / UPDATE DUE DATE
// ===================================
router.patch('/:id/pay-due', protect, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });

    const paymentAmount = Number(req.body.paymentAmount) || 0;
    const newDueDate = req.body.newDueDate; // e.g. "2026-08-30" or null

    if (paymentAmount <= 0 && !newDueDate) {
      return res.status(400).json({ message: 'Provide either a payment amount or a new due date' });
    }

    if (paymentAmount > 0) {
      order.amountPaid += paymentAmount;
      order.dueAmount = Math.max(0, order.totalPrice - order.amountPaid);
    }

    if (order.dueAmount === 0) {
      order.dueStatus = 'Paid';
      order.paymentStatus = 'Paid';
      order.dueDate = null;
      order.dueWarningSentAt = null;
    } else {
      order.dueStatus = 'Due';
      if (order.paymentStatus === 'Paid') {
        order.paymentStatus = 'Unpaid';
      }
      if (newDueDate !== undefined) {
        order.dueDate = newDueDate ? new Date(newDueDate) : null;
        order.dueWarningSentAt = null; // reset warning trigger for new due date
      }
    }

    await order.save();
    res.json({ message: 'Due bill successfully updated', order });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// GET CUSTOMERS DIRECTORY (AGGREGATED)
// ===================================
router.get('/customers/list', protect, async (req, res) => {
  try {
    const customers = await Order.aggregate([
      {
        $group: {
          _id: "$shippingAddress.phone",
          fullName: { $first: "$shippingAddress.fullName" },
          alternativePhone: { $first: "$shippingAddress.alternativePhone" },
          address: { $first: "$shippingAddress.address" },
          thana: { $first: "$shippingAddress.thana" },
          district: { $first: "$shippingAddress.district" },
          division: { $first: "$shippingAddress.division" },
          totalOrders: { $sum: 1 },
          totalSpent: { $sum: "$totalPrice" }
        }
      },
      {
        $project: {
          _id: 0,
          phone: "$_id",
          fullName: 1,
          alternativePhone: 1,
          address: 1,
          thana: 1,
          district: 1,
          division: 1,
          totalOrders: 1,
          totalSpent: 1
        }
      },
      {
        $sort: { fullName: 1 }
      }
    ]);
    res.json(customers);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// GET CUSTOMER ORDER HISTORY
// ===================================
router.get('/customers/:phone/history', protect, async (req, res) => {
  try {
    const orders = await Order.find({ "shippingAddress.phone": req.params.phone })
      .sort({ createdAt: -1 });
    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// GET SINGLE ORDER DETAILS (Invoice)
// ===================================
router.get('/:id', protect, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id)
      .populate('user', 'name phone email role')
      .populate('receivedBy', 'name');

    if (!order) return res.status(404).json({ message: 'Order not found' });

    // Enforce role check
    const isCustomer = req.user.role === 'customer';
    if (isCustomer && order.user._id.toString() !== req.user.id.toString()) {
      return res.status(401).json({ message: 'Unauthorized access to this order' });
    }

    res.json(order);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ===================================
// DELETE ORDER (Admin Only)
// ===================================
router.delete('/:id', protect, adminOnly, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });

    // Restore stock if it was not in a restored state
    const stockRestoredStatuses = ['Cancelled', 'Returned', 'Exchange', 'Refunded'];
    if (!stockRestoredStatuses.includes(order.status)) {
      for (const item of order.orderItems) {
        const product = await Product.findById(item.product);
        if (!product) continue;
        if (item.variant) {
          const variant = product.variants.find(v => v.name === item.variant);
          if (variant) variant.stock += item.qty;
        } else {
          product.stock += item.qty;
        }
        product.markModified('variants');
        await product.save();
      }
    }

    await order.deleteOne();
    res.json({ message: 'Order deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
