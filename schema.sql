CREATE DATABASE IF NOT EXISTS smart_canteen
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE smart_canteen;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_code VARCHAR(30) NOT NULL UNIQUE,
  full_name VARCHAR(100) NOT NULL,
  email VARCHAR(120) UNIQUE,
  department VARCHAR(80) NOT NULL DEFAULT 'CSE',
  role ENUM('student', 'admin') NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  is_approved TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS canteen_status (
  id TINYINT PRIMARY KEY,
  is_open TINYINT(1) NOT NULL DEFAULT 1,
  current_token INT NOT NULL DEFAULT 0,
  last_token_issued INT NOT NULL DEFAULT 100,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_single_row CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS menu_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  description VARCHAR(255) NOT NULL DEFAULT '',
  category VARCHAR(40) NOT NULL,
  price DECIMAL(10, 2) NOT NULL,
  stock INT NOT NULL DEFAULT 0,
  image_path VARCHAR(150) NOT NULL,
  emoji VARCHAR(16) NOT NULL DEFAULT '🍽️',
  prep_minutes INT NOT NULL DEFAULT 5,
  prep_type VARCHAR(40) NOT NULL DEFAULT 'Fresh',
  is_available TINYINT(1) NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  token_number INT NOT NULL UNIQUE,
  user_id INT NOT NULL,
  total_amount DECIMAL(10, 2) NOT NULL,
  status ENUM('preparing', 'ready', 'completed', 'cancelled') NOT NULL DEFAULT 'preparing',
  est_prep_minutes INT NOT NULL DEFAULT 5,
  placed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS order_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  menu_item_id INT NOT NULL,
  item_name VARCHAR(80) NOT NULL,
  unit_price DECIMAL(10, 2) NOT NULL,
  quantity INT NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  FOREIGN KEY (menu_item_id) REFERENCES menu_items(id) ON DELETE RESTRICT
);

INSERT IGNORE INTO canteen_status (id, is_open, current_token, last_token_issued)
VALUES (1, 1, 0, 100);

INSERT IGNORE INTO menu_items
  (name, description, category, price, stock, image_path, emoji, prep_minutes, prep_type)
VALUES
  ('Idly', 'Soft steamed rice cakes served with sambar & coconut chutney.', 'Breakfast', 30.00, 25, 'images/idly.png', '🥟', 3, 'Ready'),
  ('Dosa', 'Crispy golden crepe served hot with sambar & chutneys.', 'Breakfast', 45.00, 18, 'images/dosa.png', '🥞', 6, 'Fresh'),
  ('Meals', 'Traditional full South Indian thali with rice, sambar, rasam & sides.', 'Lunch', 80.00, 15, 'images/meals.png', '🍛', 4, 'Ready'),
  ('Fried Rice', 'Wok-tossed vegetable fried rice with mild spices.', 'Lunch', 70.00, 14, 'images/fried-rice.png', '🍚', 9, 'Made to Order'),
  ('Burger', 'Crispy veg patty burger with fresh lettuce & house sauce.', 'Snacks', 60.00, 12, 'images/burger.png', '🍔', 10, 'Made to Order'),
  ('Fries', 'Golden salted potato fries served crisp and hot.', 'Snacks', 40.00, 20, 'images/fries.png', '🍟', 6, 'Fresh'),
  ('Juice', 'Chilled fresh seasonal fruit juice with no added ice.', 'Drinks', 35.00, 22, 'images/juice.png', '🥤', 2, 'Ready'),
  ('Coffee', 'Freshly brewed South Indian filter coffee.', 'Drinks', 20.00, 30, 'images/coffee.png', '☕', 2, 'Ready');