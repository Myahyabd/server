const mongoose = require('mongoose');
require('dotenv').config();
const Product = require('../models/Product');

const listProducts = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log('Connected to MongoDB.');

    const products = await Product.find({}, 'name price salePrice stock category isDigital type shortDesc');
    console.log('\n--- PRODUCTS LIST ---');
    products.forEach((p, index) => {
      console.log(`${index + 1}. [${p.isDigital || p.type === 'digital' ? 'DIGITAL' : 'PHYSICAL'}] ${p.name}`);
      console.log(`   Price: ৳${p.price} | Sale Price: ৳${p.salePrice || 'N/A'}`);
      console.log(`   Category: ${p.category} | Stock: ${p.stock}`);
      console.log(`   Desc: ${p.shortDesc ? p.shortDesc.substring(0, 100) + '...' : 'No description'}`);
      console.log('---------------------');
    });

    await mongoose.disconnect();
    console.log('Disconnected.');
  } catch (err) {
    console.error(err);
  }
};

listProducts();
