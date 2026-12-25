'use strict';

const { createHandler } = require('./handler');
const { createModel } = require('./model');
const { createStore } = require('./store');

module.exports = createHandler({ createStore, createModel, env: process.env });
