import { Bot } from 'grammy'
import { config } from '../config/index.js'
import { logger } from '../utils/logger.js'
import { handleStart, handleHelp, handleStatus, resetStartTime } from './handlers/command.handler.js'
import { handleMessage } from './handlers/message.handler.js'

const bot = new Bot(config.telegram.botToken)

// Whitelist middleware
bot.use(async (ctx, next) => {
  if (config.telegram.allowedChatIds.length > 0) {
    const chatId = ctx.chat?.id
    if (!chatId || !config.telegram.allowedChatIds.includes(chatId)) {
      await ctx.reply('⛔ Unauthorized.')
      return
    }
  }
  await next()
})

bot.command('start', handleStart)
bot.command('help', handleHelp)
bot.command('status', handleStatus)
bot.on('message:text', handleMessage)

bot.catch((err) => {
  logger.error('Unhandled bot error', {
    error: err.message,
    update: JSON.stringify(err.ctx.update).slice(0, 200),
  })
})

resetStartTime()

logger.info('Starting PR Review Bot...')

bot.start({
  onStart: () => {
    logger.info('Bot is running and polling for updates')
  },
})
