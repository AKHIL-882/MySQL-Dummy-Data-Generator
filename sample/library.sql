-- Sample schema for the "Import SQL" option in the Schema Designer / Generator.
CREATE TABLE publishers (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  country VARCHAR(80),
  PRIMARY KEY (id)
);
CREATE TABLE members (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  first_name VARCHAR(50) NOT NULL,
  last_name VARCHAR(50) NOT NULL,
  email VARCHAR(255) NOT NULL,
  joined_at DATE NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_members_email (email)
);
CREATE TABLE books (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  publisher_id INT UNSIGNED NOT NULL,
  title VARCHAR(200) NOT NULL,
  isbn VARCHAR(20) NOT NULL,
  price DECIMAL(8,2) NOT NULL,
  details JSON,
  PRIMARY KEY (id),
  KEY idx_books_publisher (publisher_id),
  CONSTRAINT fk_books_publisher FOREIGN KEY (publisher_id) REFERENCES publishers (id) ON DELETE CASCADE
);
CREATE TABLE loans (
  member_id INT UNSIGNED NOT NULL,
  book_id INT UNSIGNED NOT NULL,
  loaned_at DATETIME NOT NULL,
  PRIMARY KEY (member_id, book_id),
  FOREIGN KEY (member_id) REFERENCES members (id),
  FOREIGN KEY (book_id) REFERENCES books (id)
);
